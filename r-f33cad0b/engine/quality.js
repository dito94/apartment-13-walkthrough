// Quality tiers. ?q=low|mid|high forces one (for tests). Every module reads ctx.quality; nobody else decides about devices.
const TIERS = {
  //      canvas              geometry AA   textures              light maps: full = at rest, live = while a slider moves          rest frames
  high: { dpr: 2, pixels: 5.6e6, msaa: 4, aniso: 8, tex: 2048, ntex: 1024, lmFull: 4096, lmLive: 2048, lmPacked: true, bicubic: true, accum: 32, bloom: 6, mirrors: 2, mirrorScale: 1, probe: 256 },
  mid: { dpr: 2, pixels: 2.6e6, msaa: 4, aniso: 4, tex: 1024, ntex: 1024, lmFull: 2048, lmLive: 1024, lmPacked: true, bicubic: true, accum: 24, bloom: 5, mirrors: 1, mirrorScale: .75, probe: 128 },
  low: { dpr: 2, pixels: 1.3e6, msaa: 2, aniso: 4, tex: 1024, ntex: 512, lmFull: 2048, lmLive: 512, lmPacked: true, bicubic: false, accum: 16, bloom: 4, mirrors: 1, mirrorScale: .5, probe: 128 }
};
/** Phone: longest side of a texture in pixels. 1024 only where a picture covers more than a metre and a half of the room or is seen as a whole (rugs, art), else 512 (also concrete, which is only soft clouds); relief of small patterns 256. Four bytes a pixel and mipmaps: 5.6, 1.4 and .35 MB */
function texLow(m, kind) { const t = Math.max(...(m.tile || [1, 1])), whole = m.tile?.[0] === 1 && m.tile?.[1] === 1 && /rug|art/.test(m.tex || ''); return kind === 'color' ? (t > 1.5 && !/conc/.test(m.tex)) || whole ? 1024 : 512 : t < .6 ? 256 : 512; }
export function pickQuality(renderer) {
  const forced = new URLSearchParams(location.search).get('q'), touch = matchMedia('(pointer: coarse)').matches, small = Math.min(screen.width, screen.height) < 600;
  const tier = TIERS[forced] ? forced : touch ? (small ? 'low' : 'mid') : 'high', q = { tier, ...TIERS[tier] }, max = renderer.capabilities.maxTextureSize;
  q.lmFull = Math.min(q.lmFull, max); q.lmLive = Math.min(q.lmLive, max); q.msaa = Math.min(q.msaa, renderer.capabilities.maxSamples);
  q.aniso = Math.min(q.aniso, renderer.capabilities.getMaxAnisotropy());
  q.texOf = tier === 'low' ? texLow : null;
  return q;
}
