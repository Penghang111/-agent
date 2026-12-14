// Harness Bench exports HTTPS_PROXY and a temporary CA for the runner proxy.
// Node 22's built-in fetch (bundled undici) ignores those variables, so route
// global fetch through the proxy when it is present. Loaded via NODE_OPTIONS
// from ./dsh; no effect in normal use without a proxy.
const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY
if (proxy) {
  const { fetch, ProxyAgent, setGlobalDispatcher } = require('undici')
  setGlobalDispatcher(new ProxyAgent(proxy))
  globalThis.fetch = fetch
}
