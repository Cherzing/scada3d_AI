import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/noto-sans-sc';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles/global.css';
import App from './App';
import { useAppStore } from './lib/store';

// 供端到端验收 / 自动化脚本读取状态（只读用法；不参与业务逻辑）
(window as unknown as { __twinnStore?: typeof useAppStore }).__twinnStore = useAppStore;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
