/**
 * 违禁词过滤（本站新增，面向国内口径）：命中即**不予发布**，主题与回复同一套词表。
 *
 * 三块：① 开关 + 正文字数上下限；② 词表（粘贴批量导入、搜索、单条删除、清空）；③ 试跑检测。
 * 词表落 bbs_kv 单行 JSON（core/sensitive.ts），保存后 cache.del 即时生效，零部署。
 * 界面默认展示「词表当前有多少条 / 已命中的词」这类可核对的信息：
 * 词表是「不能碰的文字组合」，站长最怕的是「我明明加了却没生效」，所以给试跑按钮当场验证。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getSensitive, putSensitive, testSensitive } from '../api';
import type { AdminSensitiveTestResult } from '../types';
import { useAdminT } from '../t';
import { useAdminAction } from '../use-action';
import { Alert, Button, Card, ErrorState, Field, Input, PageTitle, SubmitRow, Switch, Textarea } from '../ui';
import { Icon } from '../../components/icons';

export function SensitivePage() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['admin', 'sensitive'], queryFn: getSensitive });

  /** 表单态：首次回包初始化一次，之后一律以本地编辑为准（避免后台重取把正在编辑的内容冲掉） */
  const [on, setOn] = useState(false);
  const [minChars, setMinChars] = useState('0');
  const [maxChars, setMaxChars] = useState('0');
  const [words, setWords] = useState<string[]>([]);
  const hydrated = useRef(false);
  useEffect(() => {
    if (!q.data || hydrated.current) return;
    hydrated.current = true;
    setOn(q.data.on === 1);
    setMinChars(String(q.data.minChars));
    setMaxChars(String(q.data.maxChars));
    setWords(q.data.words);
  }, [q.data]);

  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [testText, setTestText] = useState('');
  const [testResult, setTestResult] = useState<AdminSensitiveTestResult | null>(null);
  const [testPending, setTestPending] = useState(false);

  const save = useAdminAction(
    () => putSensitive({ on: on ? 1 : 0, minChars: Number(minChars) || 0, maxChars: Number(maxChars) || 0, words }),
    {
      ok: t('setting_save_success', '保存成功！'),
      invalidate: [['admin', 'sensitive']],
      onData: (d) => {
        setOn(d.on === 1);
        setMinChars(String(d.minChars));
        setMaxChars(String(d.maxChars));
        setWords(d.words);
      },
    },
  );

  /** 批量导入：每行一条，兼容中文/英文逗号、顿号、分号分隔（站长习惯直接贴一段） */
  const importWords = () => {
    const items = draft
      .split(/[\n,，、;；]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    if (!items.length) return;
    setWords((prev) => {
      const seen = new Set(prev.map((w) => w.toLowerCase()));
      const next = [...prev];
      for (const w of items) {
        const key = w.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(w);
      }
      return next;
    });
    setDraft('');
  };

  const shown = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return kw ? words.filter((w) => w.toLowerCase().includes(kw)) : words;
  }, [words, search]);

  const runTest = async () => {
    setTestPending(true);
    setTestResult(null);
    try {
      setTestResult(await testSensitive(testText));
    } finally {
      setTestPending(false);
    }
  };

  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data) return <Card>{t('setting_loading', '设置加载中…')}</Card>;

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_menu_sensitive', '违禁词过滤')}</PageTitle>
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}

      <Card
        title={t('admin_sensitive_basic', '开关与字数限制')}
        footer={t(
          'admin_sensitive_basic_hint',
          '开启后：主题标题、主题正文、回复正文命中词表即发布失败，并提示命中的是哪个词；同时按下面的字数上下限校验正文（0 表示不限）。站长账号（管理员组）不拦截，便于发布版规与公告；需要全站彻底停用直接关掉本开关。编辑已存在的帖子只过词表、不校验字数，避免存量短帖改一个字就被拦。',
        )}
      >
        <Field label={t('admin_sensitive_on', '启用违禁词过滤')}>
          <Switch checked={on} onChange={setOn} label={on ? t('admin_sensitive_on_yes', '已开启') : t('admin_sensitive_on_no', '已关闭')} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('admin_sensitive_min', '正文最少字数')} hint={t('admin_sensitive_min_hint', '0 = 不限；按可见字数（非空格字符）计算')}>
            <Input inputMode="numeric" value={minChars} onChange={(e) => setMinChars(e.target.value.replace(/[^\d]/g, ''))} />
          </Field>
          <Field label={t('admin_sensitive_max', '正文最多字数')} hint={t('admin_sensitive_max_hint', '0 = 不限；超出即拒绝发布')}>
            <Input inputMode="numeric" value={maxChars} onChange={(e) => setMaxChars(e.target.value.replace(/[^\d]/g, ''))} />
          </Field>
        </div>
      </Card>

      <Card
        title={t('admin_sensitive_words', '违禁词 / 不能碰的文字组合')}
        footer={t(
          'admin_sensitive_words_hint',
          '一行一条，也可以用逗号、顿号分隔，粘进上面的框点「导入到列表」。保存时会自动去重、去掉空行与超过 32 字的超长串（长句交给人工审核）。匹配前会做规整化：全角转半角、忽略大小写、忽略空格与零宽字符、忽略 * _ ~ 这类插字符号，所以「赌 博」「赌*博」「ＤＵ博」都能命中同一条「赌博」。',
        )}
      >
        <Field label={t('admin_sensitive_import_label', '批量导入')}>
          <Textarea
            rows={3}
            value={draft}
            placeholder={t('admin_sensitive_import_ph', '每行一条，例如：\n赌博\n代开发票\n微信号')}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        <SubmitRow>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={importWords} disabled={!draft.trim()}>
              {t('admin_sensitive_import_btn', '导入到列表')}
            </Button>
            <Button variant="secondary" onClick={() => setWords([])} disabled={!words.length}>
              {t('admin_sensitive_clear', '清空词表')}
            </Button>
            <span className="text-sm text-muted-2">
              {t('admin_sensitive_count', '当前共 {n} 条').replace('{n}', String(words.length))}
            </span>
          </div>
        </SubmitRow>

        <Field label={t('admin_sensitive_search', '搜索词条')}>
          <Input value={search} placeholder={t('admin_sensitive_search_ph', '输入关键字过滤')} onChange={(e) => setSearch(e.target.value)} />
        </Field>

        {words.length === 0 ? (
          <p className="text-sm text-muted-2">{t('admin_sensitive_empty', '词表还是空的：先在上面粘贴一批，点「导入到列表」，再点下面的保存。')}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {shown.map((w) => (
              <span key={w} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-sm">
                {w}
                <button
                  type="button"
                  aria-label={t('admin_sensitive_remove', '删除')}
                  title={t('admin_sensitive_remove', '删除')}
                  className="text-muted-2 transition-colors hover:text-[#f56c6c]"
                  onClick={() => setWords((prev) => prev.filter((x) => x !== w))}
                >
                  <Icon name="close" className="size-3.5" />
                </button>
              </span>
            ))}
            {shown.length === 0 && <p className="text-sm text-muted-2">{t('admin_sensitive_no_match', '没有匹配的词条')}</p>}
          </div>
        )}
      </Card>

      <Card
        title={t('admin_sensitive_test', '试跑检测')}
        footer={t('admin_sensitive_test_hint', '按已保存的词表检测（改了词表请先点下面的保存），返回全部命中的词条与正文可见字数。')}
      >
        <Field label={t('admin_sensitive_test_label', '粘贴一段文字')}>
          <Textarea rows={3} value={testText} onChange={(e) => setTestText(e.target.value)} />
        </Field>
        <SubmitRow>
          <Button variant="secondary" onClick={() => void runTest()} disabled={testPending || !testText.trim()}>
            {testPending ? t('admin_sensitive_testing', '检测中…') : t('admin_sensitive_test_btn', '检测')}
          </Button>
        </SubmitRow>
        {testResult && (
          <div className="mt-2 space-y-1 text-sm">
            {testResult.on !== 1 && <Alert tone="warn">{t('admin_sensitive_test_off', '当前过滤开关是关的，保存并开启后才会真正拦截。')}</Alert>}
            {testResult.hits.length > 0 ? (
              <p className="text-[#f56c6c]">
                {t('admin_sensitive_test_hit', '命中 {n} 条').replace('{n}', String(testResult.hits.length))}
                {'：'}
                {testResult.hits.join('、')}
              </p>
            ) : (
              <p className="text-[#67c23a]">{t('admin_sensitive_test_miss', '未命中任何词条')}</p>
            )}
            <p className="text-muted-2">
              {t('admin_sensitive_test_chars', '可见字数 {n}').replace('{n}', String(testResult.chars))}
              {testResult.minChars > 0 || testResult.maxChars > 0
                ? t('admin_sensitive_test_range', '（当前限制：{a} ~ {b} 字）')
                    .replace('{a}', testResult.minChars > 0 ? String(testResult.minChars) : '0')
                    .replace('{b}', testResult.maxChars > 0 ? String(testResult.maxChars) : t('admin_sensitive_unlimited', '不限'))
                : ''}
            </p>
          </div>
        )}
      </Card>

      <Card>
        <SubmitRow indentClass="sm:w-10/12">
          <Button onClick={() => save.mutate()} loading={save.pending}>
            {t('point_save_setting', '保存设置')}
          </Button>
        </SubmitRow>
      </Card>
    </div>
  );
}
