/**
 * 临时只读诊断：拉最近 24h 的 Workers 调用量、D1 读量、HTTP 请求按 UA/路径分布。
 * 排查结束后随 diag-analytics.yml 一并删除。
 */
const ACCT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';

const start = new Date(Date.now() - 86_400_000).toISOString();
const end = new Date().toISOString();
const dateStart = start.slice(0, 10);
const dateEnd = end.slice(0, 10);

async function gql(query, variables, label) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) {
    console.error(`[${label}] GraphQL errors:`, JSON.stringify(json.errors, null, 2));
  }
  return json;
}

async function main() {
  const vars = { acct: ACCT, s: start, e: end, ds: dateStart, de: dateEnd };

  // 1) Workers 调用总览（按 scriptName/status/colo）
  const inv = await gql(
    `query($acct:String!,$s:Date!,$e:Date!){
      viewer{ accounts(filter:{accountTag:$acct}){
        workersInvocationsAdaptive(limit:200, filter:{datetime_geq:$s,datetime_lt:$e}){
          sum{ requests errors subrequests }
          dimensions{ scriptName status colo }
        }
      }}
    }`,
    vars,
    'invocations',
  );
  console.log('\n=== Workers 调用总览（最近24h）===');
  console.log(JSON.stringify(inv.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? inv, null, 2));

  // 2) D1 读量
  const d1 = await gql(
    `query($acct:String!,$ds:Date!,$de:Date!){
      viewer{ accounts(filter:{accountTag:$acct}){
        d1AnalyticsAdaptiveGroups(limit:50, filter:{date_geq:$ds,date_leq:$de}){
          sum{ readQueries writeQueries rowsRead rowsWritten }
          dimensions{ databaseId }
        }
      }}
    }`,
    vars,
    'd1',
  );
  console.log('\n=== D1 读量（最近24h）===');
  console.log(JSON.stringify(d1.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups ?? d1, null, 2));

  // 3) 账号下 zone 列表，再按 UA / 路径分组 HTTP 请求
  const zones = await gql(
    `query($acct:String!){ viewer{ accounts(filter:{accountTag:$acct}){ zones{ id name } } } }`,
    vars,
    'zones',
  );
  const zoneList = zones.data?.viewer?.accounts?.[0]?.zones ?? [];
  console.log('\n=== 账号下 Zone ===');
  console.log(JSON.stringify(zoneList, null, 2));

  for (const z of zoneList) {
    const ua = await gql(
      `query($z:String!,$s:Date!,$e:Date!){
        viewer{ zones(filter:{tag:$z}){
          httpRequestsAdaptiveGroups(limit:30, filter:{datetime_geq:$s,datetime_lt:$e, requestPath_like:"/api%"}){
            sum{ requests }
            dimensions{ clientRequestHTTPUserAgent requestPath edgeResponseStatus }
          }
        }}
      }`,
      { z: z.id, s: start, e: end },
      `ua-${z.name}`,
    );
    console.log(`\n=== Zone ${z.name}：/api 请求按 UA/路径 Top30 ===`);
    console.log(JSON.stringify(ua.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups ?? ua, null, 2));
  }
}

main().catch((err) => {
  console.error('diag failed:', err);
  process.exit(1);
});
