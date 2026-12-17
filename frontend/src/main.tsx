import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// 全项目所有日期选择组件：鼠标移上变小手，点击或悬停（在浏览器允许时）直接弹出日历面板
if (typeof document !== 'undefined') {
  const openDatePicker = (el: HTMLInputElement) => {
    if (el.disabled || el.readOnly) return;
    try {
      if (typeof el.showPicker === 'function') {
        el.showPicker();
      }
    } catch {
      // 浏览器安全策略要求用户手势时忽略 hover 触发异常，点击时必定弹出
    }
  };

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLInputElement && target.type === 'date') {
        openDatePicker(target);
      }
    },
    true,
  );

  document.addEventListener(
    'mouseenter',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLInputElement && target.type === 'date' && document.activeElement !== target) {
        openDatePicker(target);
      }
    },
    true,
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
