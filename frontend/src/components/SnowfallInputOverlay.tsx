import React, {useEffect, useRef} from 'react';

interface SnowfallInputOverlayProps {
  enabled: boolean;
}

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

/**
 * 聊天输入框上方的轻盈落雪与顶部积雪层（Canvas 动效，pointer-events-none，零交互遮挡）
 */
export const SnowfallInputOverlay: React.FC<SnowfallInputOverlayProps> = ({ enabled }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;

    // 积雪高度采样点（沿输入框顶部边缘平缓起伏）
    const BINS = 72;
    const snowCap = new Float32Array(BINS);
    const baseCap = new Float32Array(BINS);

    const initSnowCap = () => {
      for (let i = 0; i < BINS; i++) {
        const t = i / (BINS - 1);
        // 左右圆角处自然收薄
        const edgeFade = Math.sin(Math.min(1, t * 14) * (Math.PI / 2)) * Math.sin(Math.min(1, (1 - t) * 14) * (Math.PI / 2));
        const wave =
          4.2 +
          Math.sin(t * Math.PI * 5.2 + 0.4) * 0.85 +
          Math.sin(t * Math.PI * 11.7 + 1.9) * 0.45 +
          Math.cos(t * Math.PI * 19.3) * 0.25;
        baseCap[i] = wave * edgeFade;
        snowCap[i] = baseCap[i];
      }
    };

    const flakes: Flake[] = [];
    const spawnFlake = (randomY: boolean): Flake => ({
      x: Math.random() * Math.max(width, 300),
      y: randomY ? Math.random() * Math.max(height - 10, 40) : -Math.random() * 24,
      r: 0.9 + Math.random() * 1.65,
      vy: 0.24 + Math.random() * 0.42,
      vx: (Math.random() - 0.5) * 0.16,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.28 + Math.random() * 0.55,
    });

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const targetCount = Math.max(24, Math.min(56, Math.floor(width / 18)));
      while (flakes.length < targetCount) flakes.push(spawnFlake(true));
      if (flakes.length > targetCount) flakes.length = targetCount;
    };

    initSnowCap();
    resize();

    const ro = new ResizeObserver(() => resize());
    ro.observe(canvas);

    let tick = 0;

    const drawSnowCap = () => {
      const padX = 16;
      const spanW = Math.max(1, width - padX * 2);
      const baseY = height;

      // 柔和的冰蓝积雪渐变填充
      const grad = ctx.createLinearGradient(0, baseY - 10, 0, baseY);
      grad.addColorStop(0, 'rgba(173, 208, 244, 0.88)');
      grad.addColorStop(0.55, 'rgba(205, 228, 250, 0.94)');
      grad.addColorStop(1, 'rgba(235, 245, 255, 0.98)');

      ctx.beginPath();
      ctx.moveTo(padX, baseY);
      for (let i = 0; i < BINS; i++) {
        const x = padX + (i / (BINS - 1)) * spanW;
        const y = baseY - snowCap[i];
        if (i === 0) {
          ctx.lineTo(x, y);
        } else {
          const prevX = padX + ((i - 1) / (BINS - 1)) * spanW;
          const prevY = baseY - snowCap[i - 1];
          const midX = (prevX + x) / 2;
          const midY = (prevY + y) / 2;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
        }
      }
      ctx.lineTo(padX + spanW, baseY);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // 顶部高光细线
      ctx.beginPath();
      for (let i = 1; i < BINS - 1; i++) {
        const x = padX + (i / (BINS - 1)) * spanW;
        const y = baseY - snowCap[i] + 0.5;
        if (i === 1) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(147, 197, 253, 0.55)';
      ctx.lineWidth = 0.85;
      ctx.stroke();
    };

    const renderFrame = () => {
      tick += 0.015;
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        if (!reducedMotion) {
          f.y += f.vy;
          f.x += f.vx + Math.sin(tick + f.phase) * 0.22;
        }

        // 顶部渐显
        const fadeIn = Math.min(1, Math.max(0, f.y / 28));
        const finalAlpha = f.alpha * fadeIn;

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(147, 197, 253, ${finalAlpha.toFixed(3)})`;
        ctx.fill();

        if (!reducedMotion && f.y >= height - 4) {
          // 落到顶部积雪层时微微增厚（受上限控制并缓慢平滑回落）
          const binIdx = Math.floor(((f.x - 16) / Math.max(1, width - 32)) * (BINS - 1));
          if (binIdx >= 2 && binIdx < BINS - 2) {
            const maxH = baseCap[binIdx] + 2.6;
            snowCap[binIdx] = Math.min(maxH, snowCap[binIdx] + 0.16);
            snowCap[binIdx - 1] = Math.min(baseCap[binIdx - 1] + 2.2, snowCap[binIdx - 1] + 0.08);
            snowCap[binIdx + 1] = Math.min(baseCap[binIdx + 1] + 2.2, snowCap[binIdx + 1] + 0.08);
          }
          flakes[i] = spawnFlake(false);
        } else if (f.x < -10) {
          f.x = width + 6;
        } else if (f.x > width + 10) {
          f.x = -6;
        }
      }

      // 积雪平滑扩散与缓慢融化，维持自然起伏
      if (!reducedMotion && Math.floor(tick * 60) % 12 === 0) {
        for (let i = 1; i < BINS - 1; i++) {
          const avg = (snowCap[i - 1] + snowCap[i] * 2 + snowCap[i + 1]) / 4;
          snowCap[i] = avg - (avg - baseCap[i]) * 0.008;
        }
      }

      drawSnowCap();

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute left-0 right-0 bottom-full w-full h-[104px] z-20"
    />
  );
};

/**
 * 输入框右上角与左上角的细腻霜花冰晶纹理（纯 SVG，不影响文字输入与点击）
 */
export const FrostCornerOverlay: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  if (!enabled) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[22px] overflow-hidden z-0">
      {/* 右上角冰霜径向光晕与细腻霜晶 */}
      <svg
        className="absolute -top-2 -right-2 w-48 h-28 opacity-85"
        viewBox="0 0 220 120"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient id="frostGlowR" cx="92%" cy="10%" r="85%">
            <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.42" />
            <stop offset="38%" stopColor="#bfdbfe" stopOpacity="0.22" />
            <stop offset="72%" stopColor="#e0f2fe" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="220" height="120" fill="url(#frostGlowR)" />
        {/* 精致冰晶枝杈 */}
        <g stroke="#93c5fd" strokeLinecap="round" opacity="0.42">
          <path d="M214 6 L194 26 M206 14 L196 12 M204 16 L206 26 M199 21 L188 21 M197 23 L199 32" strokeWidth="1" />
          <path d="M216 20 L184 36 M204 26 L198 18 M196 30 L198 40 M188 34 L178 33" strokeWidth="0.8" />
          <path d="M196 4 L176 22 M188 11 L179 9 M185 14 L186 23" strokeWidth="0.75" />
          <path d="M216 38 L195 54 M208 44 L200 42 M204 47 L206 56" strokeWidth="0.7" />
          <path d="M174 5 L162 16 M169 10 L161 9" strokeWidth="0.6" opacity="0.6" />
        </g>
        <g fill="#bfdbfe" opacity="0.55">
          <circle cx="182" cy="18" r="1.2" />
          <circle cx="192" cy="38" r="1" />
          <circle cx="168" cy="24" r="0.9" />
          <circle cx="204" cy="54" r="1.1" />
          <circle cx="154" cy="12" r="0.8" />
          <circle cx="176" cy="44" r="0.8" />
        </g>
      </svg>

      {/* 左上角极淡冷霜呼吸光晕 */}
      <div
        className="absolute -top-6 -left-6 w-36 h-20 rounded-full"
        style={{
          background: 'radial-gradient(circle, rgba(191,219,254,0.22) 0%, rgba(255,255,255,0) 72%)',
        }}
      />
    </div>
  );
};
