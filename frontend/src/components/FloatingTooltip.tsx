import React, {useEffect, useRef} from 'react';

/**
 * 全局轻盈珠光悬浮提示气泡（优化快速移动与原生下拉框防闪烁）：
 * - 跳过 select / option / input / textarea，避免与原生下拉菜单和日期选择器冲突
 * - 120ms 悬浮防抖 + rAF 节流定位，快速操作时不频繁触发回流与闪烁
 */
export const FloatingTooltip: React.FC = () => {
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let activeEl: HTMLElement | null = null;
    let showTimer: number | null = null;
    let hideTimer: number | null = null;
    let rafId: number | null = null;
    let lastX = 0;
    let lastY = 0;

    const place = (x: number, y: number) => {
      const tip = tipRef.current;
      if (!tip) return;
      const pad = 12;
      const rect = tip.getBoundingClientRect();
      let left = x + 14;
      let top = y - rect.height - 14;
      if (top < pad) top = y + 18;
      if (left + rect.width > window.innerWidth - pad) {
        left = Math.max(pad, window.innerWidth - rect.width - pad);
      }
      if (top + rect.height > window.innerHeight - pad) {
        top = Math.max(pad, window.innerHeight - rect.height - pad);
      }
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };

    const scheduleShow = (el: HTMLElement, text: string, x: number, y: number) => {
      const tip = tipRef.current;
      if (!tip || !text.trim()) return;
      if (hideTimer) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
      if (activeEl === el && tip.classList.contains('show')) {
        lastX = x;
        lastY = y;
        return;
      }
      if (showTimer) window.clearTimeout(showTimer);
      activeEl = el;
      lastX = x;
      lastY = y;
      showTimer = window.setTimeout(() => {
        if (activeEl !== el || !tipRef.current) return;
        tipRef.current.textContent = text;
        tipRef.current.classList.add('show');
        place(lastX, lastY);
      }, 120);
    };

    const hide = () => {
      if (showTimer) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
      if (hideTimer) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
      activeEl = null;
      tipRef.current?.classList.remove('show');
    };

    const isFormControl = (el: HTMLElement) => {
      const tag = el.tagName;
      return tag === 'SELECT' || tag === 'OPTION' || tag === 'INPUT' || tag === 'TEXTAREA';
    };

    const findTooltipHost = (target: EventTarget | null): { el: HTMLElement; text: string } | null => {
      let cur = target instanceof HTMLElement ? target : null;
      if (cur && isFormControl(cur)) return null;
      while (cur && cur !== document.body) {
        if (isFormControl(cur)) return null;
        const nativeTitle = cur.getAttribute('title');
        if (nativeTitle && nativeTitle.trim()) {
          cur.setAttribute('data-tp-tip', nativeTitle);
          cur.removeAttribute('title');
          return { el: cur, text: nativeTitle };
        }
        const saved = cur.getAttribute('data-tp-tip') || cur.getAttribute('data-tooltip');
        if (saved && saved.trim()) {
          return { el: cur, text: saved };
        }
        cur = cur.parentElement;
      }
      return null;
    };

    const onMouseOver = (e: MouseEvent) => {
      const found = findTooltipHost(e.target);
      if (found) {
        scheduleShow(found.el, found.text, e.clientX, e.clientY);
      } else if (activeEl) {
        hide();
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!activeEl || !tipRef.current?.classList.contains('show')) return;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (activeEl && tipRef.current?.classList.contains('show')) {
          place(lastX, lastY);
        }
      });
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeEl) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !activeEl.contains(related)) {
        if (showTimer) {
          window.clearTimeout(showTimer);
          showTimer = null;
        }
        hideTimer = window.setTimeout(hide, 60);
      }
    };

    const onInterrupt = () => hide();

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('mousedown', onInterrupt, true);
    document.addEventListener('focusin', onInterrupt, true);
    window.addEventListener('scroll', onInterrupt, true);

    return () => {
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      document.removeEventListener('mousedown', onInterrupt, true);
      document.removeEventListener('focusin', onInterrupt, true);
      window.removeEventListener('scroll', onInterrupt, true);
      if (showTimer) window.clearTimeout(showTimer);
      if (hideTimer) window.clearTimeout(hideTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return <div id="tp-floating-tooltip" ref={tipRef} role="tooltip" />;
};
