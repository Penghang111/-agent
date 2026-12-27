// Fallback for Node <24. Harness Bench exports HTTP(S)_PROXY and a temporary CA.
// Node 24+ honors them natively when NODE_USE_ENV_PROXY=1 (set by ./dsh), so
// ./dsh only loads this preload on older runtimes whose built-in fetch ignores
// the proxy variables. Node <24 fetch is routed through undici's ProxyAgent.
const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY
if (proxy) {
  const { fetch, ProxyAgent, setGlobalDispatcher } = require('undici')
  setGlobalDispatcher(new ProxyAgent(proxy))
  globalThis.fetch = fetch
}
