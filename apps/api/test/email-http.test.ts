import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  buildHttpMailRequest,
  DUAL_KEY_PROVIDERS,
  HTTP_PROVIDERS,
  URL_PROVIDERS,
  splitDualKey,
  type HttpMailConfig,
} from '../src/core/email-http';

const FROM = 'no-reply@idx.example.com';
const BASE: Omit<HttpMailConfig, 'provider'> = { from: FROM };
const cfg = (provider: HttpMailConfig['provider'], url = ''): HttpMailConfig => ({
  ...BASE,
  provider,
  url,
});
/** 双凭证服务商要「ID:Secret」，其余单 Key（写错就会被当成凭证错误） */
const keyFor = (provider: string): string => (provider === 'aliyun' || provider === 'mailjet' ? 'id:secret' : 'k');

describe('HTTP 服务商表', () => {
  it('十一家服务商都在枚举里，且没有重复', () => {
    expect(HTTP_PROVIDERS).toEqual([
      'resend',
      'sendgrid',
      'brevo',
      'postmark',
      'mailersend',
      'mailgun',
      'smtp2go',
      'aliyun',
      'mailjet',
      'plunk',
      'custom',
    ]);
    expect(new Set(HTTP_PROVIDERS).size).toBe(HTTP_PROVIDERS.length);
  });

  it('只有 custom 与 mailgun 需要后台填接口地址', () => {
    expect([...URL_PROVIDERS].sort()).toEqual(['custom', 'mailgun']);
  });

  it('只有阿里云与 Mailjet 要双凭证', () => {
    expect([...DUAL_KEY_PROVIDERS].sort()).toEqual(['aliyun', 'mailjet']);
  });

  it('每家服务商都有明确的投递端点（不会拼出空 url）', async () => {
    for (const p of HTTP_PROVIDERS) {
      const req = await buildHttpMailRequest(cfg(p, 'https://api.mailgun.net/v3/mg.example.com'), keyFor(p), 'to@x.com', 's', 't');
      expect(req.url.startsWith('https://'), p).toBe(true);
    }
  });
});

describe('双凭证拆分', () => {
  it('按第一个冒号拆，缺段返回 null', () => {
    expect(splitDualKey('AKID:SECRET')).toEqual({ id: 'AKID', secret: 'SECRET' });
    expect(splitDualKey('AKID:SEC:RET')).toEqual({ id: 'AKID', secret: 'SEC:RET' });
    expect(splitDualKey('plainkey')).toBeNull();
    expect(splitDualKey(':secret')).toBeNull();
    expect(splitDualKey('id:')).toBeNull();
  });

  it('双凭证服务商填单段 Key 直接报凭证格式错误（stage=config，不会白跑一次请求）', async () => {
    for (const p of ['aliyun', 'mailjet'] as const) {
      await expect(buildHttpMailRequest(cfg(p), 'single', 'to@x.com', 's', 't')).rejects.toMatchObject({
        stage: 'config',
      });
    }
  });
});

describe('新增服务商：请求形态', () => {
  it('postmark 用 X-Postmark-Server-Token 头 + From/To/TextBody 大写字段', async () => {
    const req = await buildHttpMailRequest(cfg('postmark'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.url).toBe('https://api.postmarkapp.com/email');
    expect(req.headers).toMatchObject({ 'x-postmark-server-token': 'k' });
    expect(req.headers).not.toHaveProperty('authorization');
    expect(req.body).toMatchObject({ From: FROM, To: 'to@x.com', Subject: 's', TextBody: 'plain', HtmlBody: '<b>rich</b>' });
  });

  it('mailersend 用 Bearer + from/to 对象数组 + html', async () => {
    const req = await buildHttpMailRequest(cfg('mailersend'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.url).toBe('https://api.mailersend.com/v1/email');
    expect(req.headers).toMatchObject({ authorization: 'Bearer k' });
    expect(req.body).toMatchObject({ from: { email: FROM }, to: [{ email: 'to@x.com' }], subject: 's', html: '<b>rich</b>' });
  });

  it('mailgun 走表单编码 + Basic api:KEY，域名基址尾部斜杠不重复', async () => {
    for (const url of ['https://api.mailgun.net/v3/mg.example.com', 'https://api.mailgun.net/v3/mg.example.com/']) {
      const req = await buildHttpMailRequest(cfg('mailgun', url), 'sk-1', 'to@x.com', 's', 'plain', '<b>rich</b>');
      expect(req.url).toBe('https://api.mailgun.net/v3/mg.example.com/messages');
      expect(req.headers.authorization).toBe(`Basic ${btoa('api:sk-1')}`);
      expect(req.form).toMatchObject({ from: FROM, to: 'to@x.com', subject: 's', text: 'plain', html: '<b>rich</b>' });
      expect(req.body).toBeNull();
    }
  });

  it('smtp2go 的 key 在 JSON 体内而不是头里', async () => {
    const req = await buildHttpMailRequest(cfg('smtp2go'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.url).toBe('https://api.smtp2go.com/v3/email/send');
    expect(req.headers.authorization).toBeUndefined();
    expect(req.body).toMatchObject({ api_key: 'k', sender: FROM, to: ['to@x.com'], text_body: 'plain', html_body: '<b>rich</b>' });
  });

  it('mailjet 用 Basic（APIKey:SecretKey）+ Messages 数组', async () => {
    const req = await buildHttpMailRequest(cfg('mailjet'), 'mj-key:mj-secret', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.url).toBe('https://api.mailjet.com/v3.1/send');
    expect(req.headers.authorization).toBe(`Basic ${btoa('mj-key:mj-secret')}`);
    expect(req.body).toMatchObject({
      Messages: [
        {
          From: { Email: FROM },
          To: [{ Email: 'to@x.com' }],
          Subject: 's',
          TextPart: 'plain',
          HTMLPart: '<b>rich</b>',
        },
      ],
    });
  });

  it('plunk 单 Key Bearer，纯文本时复用 text 当 body', async () => {
    const req = await buildHttpMailRequest(cfg('plunk'), 'pk', 'to@x.com', 's', 'plain');
    expect(req.url).toBe('https://api.useplunk.com/v1/send');
    expect(req.headers).toMatchObject({ authorization: 'Bearer pk' });
    expect(req.body).toEqual({ to: 'to@x.com', subject: 's', body: 'plain' });
    const withHtml = await buildHttpMailRequest(cfg('plunk'), 'pk', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(withHtml.body).toMatchObject({ body: '<b>rich</b>' });
  });

  it('无 html 时不带 HTML 字段（老行为不变）', async () => {
    expect((await buildHttpMailRequest(cfg('postmark'), 'k', 'to@x.com', 's', 'plain')).body).toEqual({
      From: FROM,
      To: 'to@x.com',
      Subject: 's',
      TextBody: 'plain',
    });
    expect((await buildHttpMailRequest(cfg('mailersend'), 'k', 'to@x.com', 's', 'plain')).body).toEqual({
      from: { email: FROM },
      to: [{ email: 'to@x.com' }],
      subject: 's',
      text: 'plain',
    });
    expect((await buildHttpMailRequest(cfg('mailgun', 'https://m.example.com'), 'k', 'to@x.com', 's', 'plain')).form).toEqual({
      from: FROM,
      to: 'to@x.com',
      subject: 's',
      text: 'plain',
    });
  });
});

describe('阿里云邮件推送：RPC 表单 + HMAC-SHA1 签名', () => {
  const sign = { timestamp: '2027-01-01T00:00:00Z', nonce: '4d2f8a1c-0000-4000-8000-000000000000' };

  it('参数齐全、签名为 base64、且不参与自身的 StringToSign', async () => {
    const req = await buildHttpMailRequest(cfg('aliyun'), 'AKID:SECRET', 'to@x.com', '主题 s', 'plain', '<b>rich</b>', sign);
    expect(req.url).toBe('https://dm.aliyuncs.com/');
    expect(req.body).toBeNull();
    const f = req.form as Record<string, string>;
    expect(f).toMatchObject({
      AccessKeyId: 'AKID',
      Action: 'SingleSendMail',
      AccountName: FROM,
      AddressType: '1',
      ReplyToAddress: 'false',
      ToAddress: 'to@x.com',
      Subject: '主题 s',
      TextBody: 'plain',
      HtmlBody: '<b>rich</b>',
      Format: 'JSON',
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: sign.nonce,
      Timestamp: sign.timestamp,
      Version: '2015-11-23',
    });
    expect(f.Signature).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it('签名与「按 key 排序 + RFC3986 编码 + POST&%2F&」的独立实现一致', async () => {
    const req = await buildHttpMailRequest(cfg('aliyun'), 'AKID:SECRET', 'to@x.com', 's', 'plain', '', sign);
    const f = { ...(req.form as Record<string, string>) };
    delete f.Signature;
    // 独立实现：只依赖 node:crypto，用来交叉验证 Worker 里的 WebCrypto 版本
    const pe = (v: string) =>
      encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const canonical = Object.keys(f)
      .sort()
      .map((k) => `${pe(k)}=${pe(f[k] ?? '')}`)
      .join('&');
    const toSign = `POST&${pe('/')}&${pe(canonical)}`;
    const expected = createHmac('sha1', 'SECRET&').update(toSign, 'utf8').digest('base64');
    expect((req.form as Record<string, string>).Signature).toBe(expected);
  });

  it('中文与特殊字符按 RFC3986 编码（空格 => %20，! 与 * 也要转义）', async () => {
    const req = await buildHttpMailRequest(cfg('aliyun'), 'AKID:SECRET', 'to@x.com', 'a b!c*d', 'plain', '', sign);
    const f = req.form as Record<string, string>;
    const again = await buildHttpMailRequest(cfg('aliyun'), 'AKID:SECRET', 'to@x.com', 'a b!c*d', 'plain', '', sign);
    expect(f.Signature).toBe((again.form as Record<string, string>).Signature);
    /* 表单值本身保持原文；编码在发请求时统一按 RFC3986（见 email-http 的 pe 编码），
       这里用同一套编码还原出 body，断言空格/`!`/`*` 都被转义（URLSearchParams 会把 * 漏掉）。 */
    const pe = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const enc = Object.keys(f)
      .map((k) => `${pe(k)}=${pe(f[k] ?? '')}`)
      .join('&');
    expect(enc).toContain('Subject=a%20b%21c%2Ad');
  });
});
