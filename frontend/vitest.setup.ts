import "@testing-library/jest-dom";
(globalThis as { __KARNEX_NO_WAIT__?: boolean }).__KARNEX_NO_WAIT__ = true;
// what the app keeps for a page refresh must not leak from one test into the next
afterEach(() => { try { window.sessionStorage.clear(); } catch { /* no storage */ } });
