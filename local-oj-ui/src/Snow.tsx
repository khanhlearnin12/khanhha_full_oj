import { useEffect, useRef } from "react";

type Flake = { x: number; y: number; r: number; v: number; drift: number; a: number };

export default function Snow({ enabled = true }: { enabled?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let w = 0;
    let h = 0;
    let raf = 0;
    const flakes: Flake[] = [];

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const makeFlake = (randomY = true): Flake => ({
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -10,
      r: Math.random() * 2.2 + 0.8,
      v: Math.random() * 0.8 + 0.35,
      drift: Math.random() * 0.8 - 0.4,
      a: Math.random() * 0.45 + 0.35,
    });

    const init = () => {
      flakes.length = 0;
      const count = Math.min(120, Math.max(50, Math.floor((w * h) / 18000)));
      for (let i = 0; i < count; i++) flakes.push(makeFlake(true));
    };

    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.y += f.v;
        f.x += f.drift + Math.sin(f.y * 0.01) * 0.2;
        if (f.y > h + 8) {
          f.y = -8;
          f.x = Math.random() * w;
        }
        if (f.x > w + 8) f.x = -8;
        if (f.x < -8) f.x = w + 8;
        ctx.beginPath();
        ctx.fillStyle = `rgba(255,255,255,${f.a})`;
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = window.requestAnimationFrame(tick);
    };

    resize();
    init();
    tick();
    window.addEventListener("resize", resize);

    return () => {
      window.removeEventListener("resize", resize);
      window.cancelAnimationFrame(raf);
    };
  }, [enabled]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} className="snow-canvas" aria-hidden="true" />;
}
