"use strict";
// Fundo da central: três camadas de estrelas com paralaxe, poeira azul em deriva lenta e um meteoro ocasional.
(function () {
  const cv = document.getElementById("cosmos");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let W = 0, H = 0, dpr = 1, stars = [], clouds = [], meteor = null, nextMeteor = 6;
  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };

  // Gerador com semente: o céu é o mesmo a cada visita.
  let seed = 20231;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

  function build() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seed = 20231;
    const n = Math.round((W * H) / 5200);
    stars = [];
    for (let i = 0; i < n; i++) {
      const layer = rnd() < 0.62 ? 0 : rnd() < 0.75 ? 1 : 2;
      stars.push({
        x: rnd() * (W + 120) - 60, y: rnd() * (H + 120) - 60, layer,
        r: [0.55, 0.95, 1.5][layer] * (0.7 + rnd() * 0.6),
        a: [0.35, 0.6, 0.9][layer] * (0.6 + rnd() * 0.4),
        ph: rnd() * 6.283, sp: 0.3 + rnd() * 1.2,
        warm: rnd() < 0.08,
      });
    }
    clouds = [
      { x: 0.78, y: 0.18, r: 0.62, c: "0,38,120", a: 0.34, dx: 0.010, dy: 0.006 },
      { x: 0.12, y: 0.82, r: 0.55, c: "0,22,57", a: 0.55, dx: -0.008, dy: 0.009 },
      { x: 0.55, y: 0.60, r: 0.38, c: "254,57,4", a: 0.045, dx: 0.012, dy: -0.007 },
    ];
  }

  function frame(ms) {
    const t = ms / 1000;
    mouse.x += (mouse.tx - mouse.x) * 0.04;
    mouse.y += (mouse.ty - mouse.y) * 0.04;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    const S = Math.max(W, H);
    for (const c of clouds) {
      const cx = (c.x + Math.sin(t * c.dx * 6) * 0.05) * W - mouse.x * 10;
      const cy = (c.y + Math.cos(t * c.dy * 6) * 0.05) * H - mouse.y * 10;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, c.r * S);
      g.addColorStop(0, `rgba(${c.c},${c.a})`);
      g.addColorStop(1, `rgba(${c.c},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    for (const s of stars) {
      const depth = [6, 16, 34][s.layer];
      const x = s.x - mouse.x * depth, y = s.y - mouse.y * depth;
      const tw = calm ? 1 : 0.72 + 0.28 * Math.sin(t * s.sp + s.ph);
      ctx.globalAlpha = s.a * tw;
      ctx.fillStyle = s.warm ? "#ffd9c7" : "#eef2ff";
      ctx.beginPath();
      ctx.arc(x, y, s.r, 0, 6.283);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (!calm) {
      if (!meteor && t > nextMeteor) {
        meteor = { x: W * (0.2 + Math.random() * 0.7), y: -20, vx: -260 - Math.random() * 160, vy: 300 + Math.random() * 120, life: 0 };
      }
      if (meteor) {
        meteor.life += 1 / 60;
        meteor.x += meteor.vx / 60; meteor.y += meteor.vy / 60;
        const tail = 0.16, a = Math.max(0, 1 - meteor.life / 1.1);
        const g = ctx.createLinearGradient(meteor.x, meteor.y, meteor.x - meteor.vx * tail, meteor.y - meteor.vy * tail);
        g.addColorStop(0, `rgba(255,255,255,${0.9 * a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.strokeStyle = g; ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(meteor.x, meteor.y);
        ctx.lineTo(meteor.x - meteor.vx * tail, meteor.y - meteor.vy * tail);
        ctx.stroke();
        if (a <= 0 || meteor.y > H + 40) { meteor = null; nextMeteor = t + 9 + Math.random() * 14; }
      }
      requestAnimationFrame(frame);
    }
  }

  build();
  window.addEventListener("resize", () => { build(); if (calm) frame(0); });
  window.addEventListener("pointermove", (e) => {
    mouse.tx = e.clientX / W - 0.5; mouse.ty = e.clientY / H - 0.5;
  }, { passive: true });
  requestAnimationFrame(frame);
})();
