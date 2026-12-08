import { describe, it, expect, vi } from "vitest";
import { stageStates, docsKeyOf, fingerprint, requestStageAction, onStageAction, type StageFacts } from "../Tabs/sysStages";

const a = { name: "a.xlsx", size: 10, lastModified: 1 };
const b = { name: "b.pdf", size: 20, lastModified: 2 };
const docs = docsKeyOf([a, b]);

/** Every stage finished for the current input. */
const allDone = (): StageFacts => ({
  files: { inScope: 2, obsolete: 0, analysed: 2 }, docsKey: docs,
  issues: { total: 1, open: 0 }, hwMergeKey: "m1", hwPinKey: "p1", archKey: "x1", functions: 3,
  keys: { analysed: docs, synced: docs, merged: "m1", pinned: "p1", arch: "x1" },
});
const states = (f: StageFacts) => Object.fromEntries(Object.entries(stageStates(f)).map(([k, v]) => [k, v.state]));

describe("System Engineering stages", () => {
  it("a new project: Collect, Analysis and HW Signals Pending, Sync off until something is analysed", () => {
    const s = stageStates({ files: { inScope: 0, obsolete: 0, analysed: 0 }, docsKey: "", issues: { total: 0, open: 0 },
      hwMergeKey: "m", hwPinKey: "p", archKey: "x", functions: 0, keys: {} });
    expect(s.specs).toMatchObject({ state: "pending", done: 0, text: "No specification added yet" });
    expect(s.analysis.state).toBe("pending");
    expect(s.sync.state).toBe("off");
    expect(s.sysconfig.state).toBe("pending");          // nothing to sync: H/W Signals can start, nothing done yet
    expect(s.sysarch.state).toBe("pending");
  });

  it("all done when every stage finished for the input it has now", () => {
    expect(states(allDone())).toEqual({ specs: "done", analysis: "done", sync: "done", sysconfig: "done", sysarch: "done" });
  });

  it("a changed specification file sends every stage after Collect back to Pending 0 %, keeping their keys", () => {
    const f = allDone();
    f.docsKey = docsKeyOf([a, { ...b, lastModified: 3 }]);       // b.pdf: a new version
    f.files.analysed = 1;
    const s = stageStates(f);
    expect(s.specs).toMatchObject({ state: "active", text: "1 of 2 files analysed · press Analysis" });
    expect(s.analysis).toMatchObject({ state: "pending", done: 0, text: "Specifications changed · analyse again" });
    expect(s.sync).toMatchObject({ state: "pending", done: 0 });
    expect(s.sysconfig).toMatchObject({ state: "pending", done: 0, text: "Sync changed · review the signals again" });
    expect(s.sysarch).toMatchObject({ state: "pending", done: 0, text: "H/W Signals changed · review the features again" });
  });

  it("new analysis results put Sync at Pending 0 % and the later stages with it", () => {
    const f = allDone();
    f.keys.synced = "an older analysis";
    expect(states(f)).toEqual({ specs: "done", analysis: "done", sync: "pending", sysconfig: "pending", sysarch: "pending" });
    expect(stageStates(f).sync.text).toBe("New analysis results · sync again");
  });

  it("open issues keep Sync in progress", () => {
    const f = allDone();
    f.issues = { total: 4, open: 3 };
    expect(stageStates(f).sync).toMatchObject({ state: "active", done: 2, total: 5, text: "Synced · 3 issues open" });
    expect(stageStates(f).sysconfig.state).toBe("pending");
  });

  it("HW Signals: merged, then mapped; a change there resets System Architecture only", () => {
    const f = allDone();
    f.hwPinKey = "p2";                                     // a pin changed
    let s = stageStates(f);
    expect(s.sync.state).toBe("done");
    expect(s.sysconfig).toMatchObject({ state: "active", done: 1, total: 2 });
    expect(s.sysarch.state).toBe("pending");
    f.keys.pinned = "p2";
    s = stageStates(f);
    expect(s.sysconfig.state).toBe("done");
    expect(s.sysarch.state).toBe("done");                 // its own key is unchanged
  });

  it("the analysis running shows its progress; the stages after it wait", () => {
    const f = allDone();
    f.analysing = { done: 1, total: 2 };
    const s = stageStates(f);
    expect(s.analysis).toMatchObject({ state: "active", done: 1, total: 2 });
    expect(s.sync.state).toBe("pending");
  });

  it("every file obsolete: Collect says so, and the stages after it wait until Analysis takes note", () => {
    const f = allDone();
    f.files = { inScope: 0, obsolete: 2, analysed: 0 };
    f.docsKey = "";
    let s = stageStates(f);
    expect(s.specs.text).toBe("Every specification file is obsolete");
    expect(s.analysis).toMatchObject({ state: "pending", text: "Every file is obsolete · press Analysis to update" });
    expect(s.sync.state).toBe("off");
    expect(s.sysconfig.state).toBe("pending");             // kept, to be reviewed again
    expect(s.sysarch.state).toBe("pending");
    // Analysis pressed: nothing analysed any more; H/W Signals is to be merged and mapped again for the new input
    f.keys = { ...f.keys, analysed: "", synced: "" };
    f.hwMergeKey = "m-without-specs";
    s = stageStates(f);
    expect(s.analysis.text).toBe("Nothing to analyse yet");
    expect(s.sysconfig).toMatchObject({ state: "pending", text: "Signals changed · merge and map again" });
  });

  it("keys: the order of the files does not matter, their versions do", () => {
    expect(docsKeyOf([b, a])).toBe(docs);
    expect(docsKeyOf([a, { ...b, size: 21 }])).not.toBe(docs);
    expect(fingerprint({ x: 1 })).toBe(fingerprint({ x: 1 }));
    expect(fingerprint({ x: 1 })).not.toBe(fingerprint({ x: 2 }));
  });

  it("an Analysis press before the set-up steps listen is kept until they do", () => {
    requestStageAction("analyse");
    const l = vi.fn();
    const off = onStageAction(l);
    expect(l).toHaveBeenCalledWith("analyse");
    requestStageAction("analyse");
    expect(l).toHaveBeenCalledTimes(2);
    off();
  });

  it("System architecture says which baseline it was approved in, and that new changes are in progress since", () => {
    const f = allDone();
    expect(stageStates({ ...f, baseline: null }).sysarch.text).toBe("System architecture approved · not in a baseline yet");
    expect(stageStates({ ...f, baseline: { label: "SYS-BL v1.0", changed: false } }).sysarch.text).toBe("System architecture approved · SYS-BL v1.0");
    expect(stageStates({ ...f, baseline: { label: "SYS-BL v1.0", changed: true } }).sysarch.text)
      .toBe("Approved in SYS-BL v1.0 · new changes approved, not in a baseline yet");
    // a feature changed after the baseline, not approved again yet
    const s = stageStates({ ...f, archKey: "x2", baseline: { label: "SYS-BL v1.0", changed: false } }).sysarch;
    expect(s).toMatchObject({ state: "active", text: "Approved in SYS-BL v1.0 · new changes in progress" });
  });
});
