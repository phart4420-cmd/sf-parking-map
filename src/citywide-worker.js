// Off-main-thread fetch + hydrate of the citywide curb bundle, plus status evaluation.
import { loadCitywideBundle } from "./bundle.js";
import { evaluateCurbSegment } from "./rules.js";

let curbs = [];

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.type === "status") {
      const opts = { rppPermit: msg.rppPermit || null };
      const numIds = new Array(curbs.length);
      const statuses = new Array(curbs.length);
      for (let i = 0; i < curbs.length; i++) {
        numIds[i] = curbs[i].numId;
        statuses[i] = evaluateCurbSegment(curbs[i], msg.sfTime, opts).status;
      }
      self.postMessage({ type: "status", reqId: msg.reqId, numIds, statuses });
      return;
    }

    const url = new URL(msg.url || "../data/citywide.json", self.location.href);
    const result = await loadCitywideBundle(url);
    curbs = result.curbs;
    self.postMessage({ type: "loaded", ok: true, curbs: result.curbs, generated: result.generated, counts: result.counts });
  } catch (err) {
    self.postMessage({ type: msg.type === "status" ? "status" : "loaded", ok: false, reqId: msg.reqId, error: String(err?.message || err) });
  }
};
