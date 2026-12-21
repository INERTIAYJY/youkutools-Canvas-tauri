/**
 * WindowResizeHandles — 主窗口无边框（decorations: false）时的可见缩放手柄。
 *
 * 自绘标题栏后系统边框只剩最外缘 1~2px，鼠标很难抓准；这里在四边与四角补一层
 * 可拖拽热区，按下后交给 Tauri 的 startResizeDragging 让系统完成缩放，
 * 因此比例锁定、最小尺寸等既有约束仍由原生窗口与 useMainWindowSize 负责。
 * 最大化或全屏时不渲染，避免覆盖系统手势区域。
 */
import { memo, useEffect, useState } from 'react';

type ResizeDirection =
  | 'North' | 'South' | 'East' | 'West'
  | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';

const HANDLES: { direction: ResizeDirection; className: string }[] = [
  { direction: 'NorthWest', className: 'window-resize-handle--nw' },
  { direction: 'North', className: 'window-resize-handle--n' },
  { direction: 'NorthEast', className: 'window-resize-handle--ne' },
  { direction: 'West', className: 'window-resize-handle--w' },
  { direction: 'East', className: 'window-resize-handle--e' },
  { direction: 'SouthWest', className: 'window-resize-handle--sw' },
  { direction: 'South', className: 'window-resize-handle--s' },
  { direction: 'SouthEast', className: 'window-resize-handle--se' },
];

async function startResize(direction: ResizeDirection): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startResizeDragging(direction);
  } catch (error) {
    // 权限缺失或非 Tauri 环境时静默降级；不能因此打断画布交互。
    console.warn('[窗口缩放] 手柄启动失败:', error);
  }
}

function WindowResizeHandles() {
  // 默认显示；确认处于最大化/全屏或非 Tauri 环境后隐藏。
  const [active, setActive] = useState(true);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const sync = async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const [maximized, fullscreen] = await Promise.all([win.isMaximized(), win.isFullscreen()]);
        if (!disposed) setActive(!maximized && !fullscreen);
        if (!unlisten && !disposed) unlisten = await win.onResized(() => { void sync(); });
      } catch {
        if (!disposed) setActive(false);
      }
    };
    void sync();
    return () => { disposed = true; unlisten?.(); };
  }, []);

  if (!active) return null;

  return (
    <div className="window-resize-handles" aria-hidden="true">
      {HANDLES.map(({ direction, className }) => (
        <div
          key={direction}
          className={`window-resize-handle ${className}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            void startResize(direction);
          }}
        />
      ))}
      <div className="window-resize-grip" />
    </div>
  );
}

export default memo(WindowResizeHandles);
