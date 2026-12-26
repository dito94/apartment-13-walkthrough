// Raw input -> gestures for the controller of the present mode (ctx.modes[mode], see README). Movement and plan modules register their controllers.
export function createInput(ctx) {
  const { canvas } = ctx, keys = new Set(), stick = { x: 0, y: 0 }, pts = new Map(); let run = false, press = null, pinch = null;
  const to = (name, ...a) => ctx.modes[ctx.state.mode]?.[name]?.(...a), at = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const KEYS = /^(Key[WASD]|Arrow(Up|Down|Left|Right)|Shift(Left|Right)|Space)$/;
  const opt = { passive: false };
  canvas.addEventListener('pointerdown', e => {
    if (e.button > 0 && e.pointerType === 'mouse' && e.button !== 2) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    const [x, y] = at(e); pts.set(e.pointerId, { x, y });
    if (pts.size === 1) press = { id: e.pointerId, x, y, x0: x, y0: y, t: performance.now(), drag: false, alt: e.button === 2 || e.shiftKey, touch: e.pointerType !== 'mouse' };
    if (pts.size === 2) { if (press?.drag) to('dragEnd'); press = null; pinch = spread(); }
    to('down', x, y); e.preventDefault(); canvas.focus?.({ preventScroll: true });
  }, opt);
  function spread() { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  canvas.addEventListener('pointermove', e => {
    const [x, y] = at(e), p = pts.get(e.pointerId);
    if (!p) { if (e.pointerType === 'mouse') to('hover', x, y); return; }
    p.x = x; p.y = y;
    if (pinch && pts.size === 2) { const s = spread(); to('pinch', s.d / pinch.d, s.x - pinch.x, s.y - pinch.y, s.x, s.y); pinch = s; return; }
    if (!press || press.id !== e.pointerId) return;
    if (!press.drag && Math.hypot(x - press.x0, y - press.y0) > (press.touch ? 9 : 4)) { press.drag = true; to('hover', null); }
    if (press.drag) to('drag', x - press.x, y - press.y, { alt: press.alt, touch: press.touch });
    press.x = x; press.y = y;
  }, opt);
  const end = e => {
    if (!pts.delete(e.pointerId)) return;
    if (press?.id === e.pointerId) { if (press.drag) to('dragEnd'); else if (e.type === 'pointerup' && performance.now() - press.t < 600) to('tap', press.x0, press.y0, { touch: press.touch, alt: press.alt }); press = null; }
    if (pts.size === 2) pinch = spread();                      // the third finger is gone: the other two go on from where they are
    else if (pinch) { pinch = null; for (const [id, q] of pts) press = { id, x: q.x, y: q.y, x0: q.x, y0: q.y, t: 0, drag: true, alt: false, touch: true }; }      // one finger stays down: it goes on as a drag, and is no tap when it leaves
  };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => to('hover', null)); canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { e.preventDefault(); to('wheel', e.deltaY * (e.deltaMode ? 30 : 1), e.ctrlKey, ...at(e)); }, opt);
  // on window, after the interface: it stops the event while someone types or a dialog is open
  addEventListener('keydown', e => { if (e.key === 'Meta') keys.clear(); if (!KEYS.test(e.code) || e.ctrlKey || e.metaKey || e.altKey) return; if (!keys.has(e.code)) { keys.add(e.code); to('key', e.code); } if (!/^Shift/.test(e.code) && !e.target.closest?.('button, input, dialog')) e.preventDefault(); });
  addEventListener('keyup', e => { if (e.key === 'Meta') keys.clear(); keys.delete(e.code); });      // a Mac sends no keyup for the other keys while Cmd is down
  addEventListener('blur', () => keys.clear());
  const api = {
    keys, stick,
    get running() { return run || keys.has('ShiftLeft') || keys.has('ShiftRight'); },
    /** wish to walk: x right, y forward, -1..1. turn: arrow keys left/right */
    get move() { const k = c => keys.has(c) ? 1 : 0; let x = k('KeyD') - k('KeyA') + stick.x, y = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown') - stick.y; const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; } return { x, y, turn: k('ArrowRight') - k('ArrowLeft') }; },
    /** the part the interface sees (engine.input) */
    ui: { joystick(x, y) { stick.x = x; stick.y = y; if (x || y) { to('key', 'stick'); ctx.wake(); } }, look(dx, dy) { to('drag', dx, dy, { touch: true }); }, run(b) { run = b; } }
  };
  return api;
}
