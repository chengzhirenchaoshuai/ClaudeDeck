import { useCallback, useRef, useEffect, useState, lazy, Suspense } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { TitleBar } from './TitleBar';
import { useFileStore } from '../../stores/fileStore';

// 文件预览带 CodeMirror 及各语言包（体积最大的一块），按需加载
const FilePreview = lazy(() => import('../files/FilePreview').then((m) => ({ default: m.FilePreview })));

interface AppShellProps {
  sidebar: React.ReactNode;
  main: React.ReactNode;
  secondary?: React.ReactNode;
}

const MIN_PANEL_WIDTH = 200;
const MAX_PANEL_WIDTH = 600;
const COLLAPSE_THRESHOLD = 120;

/* Sidebar width constants */
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 450;
const SIDEBAR_COLLAPSE_THRESHOLD = 100;

/* Preview panel width constants */
const MIN_PREVIEW_WIDTH = 300;
const MAX_PREVIEW_WIDTH = 1200;

export function AppShell({ sidebar, main, secondary }: AppShellProps) {
  const sidebarOpen = useSettingsStore((s) => s.sidebarOpen);
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const secondaryPanelOpen = useSettingsStore((s) => s.secondaryPanelOpen);
  const secondaryPanelWidth = useSettingsStore((s) => s.secondaryPanelWidth);
  const toggleSecondaryPanel = useSettingsStore((s) => s.toggleSecondaryPanel);

  /* File preview state — when a file is selected, we enter "preview mode" */
  const selectedFile = useFileStore((s) => s.selectedFile);
  const isFilePreviewMode = !!selectedFile;
  // 首次进入预览模式时才挂载 FilePreview（触发加载），之后保持挂载以保留收起动画
  const [previewMounted, setPreviewMounted] = useState(false);
  if (isFilePreviewMode && !previewMounted) setPreviewMounted(true);

  // 拖动调整宽度期间关闭面板的宽度动画：外层容器有 300ms 宽度过渡而内容宽度是即时的，
  // 不关的话拖动时内容先变、外框再慢慢跟上，看起来像分两段
  const [isResizing, setIsResizing] = useState(false);
  const panelTransition = isResizing ? '' : 'transition-all duration-300 ease-out';

  // --- Right-side panel dragging (secondary + preview) ---
  const isRightDragging = useRef(false);
  const rightStartX = useRef(0);
  const rightStartWidth = useRef(0);

  /* Preview panel resizable width — default to 50% of window */
  const [previewWidth, setPreviewWidth] = useState(() =>
    Math.round(window.innerWidth * 0.5)
  );

  /* Remember panel states before entering preview mode so we can restore them on exit */
  const panelStateBeforePreview = useRef<{ sidebar: boolean; secondary: boolean } | null>(null);

  /* Re-calculate default when entering preview mode */
  const prevPreviewMode = useRef(false);
  useEffect(() => {
    if (isFilePreviewMode && !prevPreviewMode.current) {
      // Entering preview mode — save current panel state and collapse them
      setPreviewWidth(Math.round(window.innerWidth * 0.5));
      panelStateBeforePreview.current = {
        sidebar: sidebarOpen,
        secondary: secondaryPanelOpen,
      };
      if (sidebarOpen) toggleSidebar();
      if (secondaryPanelOpen) toggleSecondaryPanel();
    } else if (!isFilePreviewMode && prevPreviewMode.current) {
      // Exiting preview mode — restore panels to their previous state
      const saved = panelStateBeforePreview.current;
      if (saved) {
        if (saved.sidebar && !sidebarOpen) toggleSidebar();
        if (saved.secondary && !secondaryPanelOpen) toggleSecondaryPanel();
        panelStateBeforePreview.current = null;
      }
    }
    prevPreviewMode.current = isFilePreviewMode;
  }, [isFilePreviewMode, sidebarOpen, toggleSidebar, secondaryPanelOpen, toggleSecondaryPanel]);

  // Refs to avoid re-registering global listeners when these values change
  const isFilePreviewModeRef = useRef(isFilePreviewMode);
  isFilePreviewModeRef.current = isFilePreviewMode;
  const secondaryPanelWidthRef = useRef(secondaryPanelWidth);
  secondaryPanelWidthRef.current = secondaryPanelWidth;
  const previewWidthRef = useRef(previewWidth);
  previewWidthRef.current = previewWidth;

  const handleRightMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isRightDragging.current = true;
    setIsResizing(true);
    rightStartX.current = e.clientX;
    rightStartWidth.current = isFilePreviewModeRef.current
      ? previewWidthRef.current
      : secondaryPanelWidthRef.current;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isRightDragging.current) return;
      const delta = rightStartX.current - e.clientX;
      const newWidth = rightStartWidth.current + delta;

      if (isFilePreviewModeRef.current) {
        if (newWidth < COLLAPSE_THRESHOLD) {
          isRightDragging.current = false;
          setIsResizing(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          useFileStore.getState().closePreview();
          return;
        }
        setPreviewWidth(
          Math.max(MIN_PREVIEW_WIDTH, Math.min(MAX_PREVIEW_WIDTH, newWidth))
        );
      } else {
        if (newWidth < COLLAPSE_THRESHOLD) {
          isRightDragging.current = false;
          setIsResizing(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          const settings = useSettingsStore.getState();
          if (settings.secondaryPanelOpen) settings.toggleSecondaryPanel();
          return;
        }
        useSettingsStore.getState().setSecondaryPanelWidth(
          Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, newWidth))
        );
      }
    };

    const handleMouseUp = () => {
      if (!isRightDragging.current) return;
      isRightDragging.current = false;
      setIsResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      // Safety: reset body styles if component unmounts mid-drag
      if (isRightDragging.current) {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
  }, []);

  // --- Sidebar dragging ---
  const isSidebarDragging = useRef(false);
  const sidebarStartX = useRef(0);
  const sidebarStartW = useRef(0);

  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;

  const handleSidebarMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isSidebarDragging.current = true;
    setIsResizing(true);
    sidebarStartX.current = e.clientX;
    sidebarStartW.current = sidebarWidthRef.current;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      if (!isSidebarDragging.current) return;
      // Dragging right increases sidebar width
      const delta = e.clientX - sidebarStartX.current;
      const newW = sidebarStartW.current + delta;
      if (newW < SIDEBAR_COLLAPSE_THRESHOLD) {
        isSidebarDragging.current = false;
        setIsResizing(false);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        const settings = useSettingsStore.getState();
        if (settings.sidebarOpen) settings.toggleSidebar();
        return;
      }
      useSettingsStore.getState().setSidebarWidth(
        Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, newW))
      );
    };
    const handleUp = () => {
      if (!isSidebarDragging.current) return;
      isSidebarDragging.current = false;
      setIsResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      if (isSidebarDragging.current) {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
  }, []);

  /* Compute sidebar visibility: hidden when file preview is active (reclaim space) */
  const showSidebar = sidebarOpen && !isFilePreviewMode;
  const showFloatingSidebar = sidebarOpen && isFilePreviewMode;
  /* Secondary panel: normal mode when no preview, floating overlay when preview is active */
  const showSecondary = secondaryPanelOpen && !isFilePreviewMode;
  const showFloatingSecondary = secondaryPanelOpen && isFilePreviewMode;

  return (
    <div className="flex flex-col h-full w-full overflow-hidden gradient-bg">
      {/* 标题栏透明，面板行向上延伸到它下面，见 App.css 的 .app-titlebar / .app-row */}
      <TitleBar showTitle={!showSidebar} />
      <div className="app-row flex flex-1 min-h-0 w-full overflow-hidden">
      {/* Sidebar — animates to w-0 when hidden or preview mode */}
      <div
        className={`flex-shrink-0 overflow-hidden ${panelTransition}`}
        style={{ width: showSidebar ? `${sidebarWidth}px` : '0px' }}
      >
        <div
          className="h-full overflow-y-auto overflow-x-hidden bg-bg-sidebar glass-pane"
          style={{ width: `${sidebarWidth}px` }}
        >
          {sidebar}
        </div>
      </div>
      {/* Sidebar resize handle — outside overflow-hidden so hit area isn't clipped */}
      {showSidebar && (
        <div
          onMouseDown={handleSidebarMouseDown}
          className="w-[9px] -ml-px -mr-px h-full flex-shrink-0 relative cursor-col-resize z-10
            flex items-center justify-center group"
        >
          <div className="w-px h-full bg-border-subtle group-hover:bg-accent/40 transition-colors" />
        </div>
      )}

      {/* Main Panel — full-height, separated by vertical border lines */}
      <div className="flex-1 min-w-0 flex flex-col bg-bg-chat glass-pane overflow-hidden">
        {main}
      </div>

      {/* File Preview resize handle — outside overflow-hidden */}
      {isFilePreviewMode && (
        <div
          onMouseDown={handleRightMouseDown}
          className="w-[9px] -ml-px -mr-px h-full flex-shrink-0 relative cursor-col-resize z-10
            flex items-center justify-center group"
        >
          <div className="w-px h-full bg-border-subtle group-hover:bg-accent/40 transition-colors" />
        </div>
      )}
      {/* File Preview Panel — animates in/out */}
      <div
        className={`flex-shrink-0 overflow-hidden ${panelTransition}`}
        style={{ width: isFilePreviewMode ? `${previewWidth}px` : '0px' }}
      >
        <div className="h-full overflow-hidden flex flex-col bg-bg-chat glass-pane"
          style={{ width: `${previewWidth}px` }}>
          {previewMounted && (
            <Suspense fallback={null}>
              <FilePreview />
            </Suspense>
          )}
        </div>
      </div>

      {/* Secondary Panel resize handle — outside overflow-hidden */}
      {secondary && showSecondary && (
        <div
          onMouseDown={handleRightMouseDown}
          className="w-[9px] -ml-px -mr-px h-full flex-shrink-0 relative cursor-col-resize z-10
            flex items-center justify-center group"
        >
          <div className="w-px h-full bg-border-subtle group-hover:bg-accent/40 transition-colors" />
        </div>
      )}
      {/* Secondary Panel — animates to w-0 when hidden or preview mode */}
      {secondary && (
        /* 用 clip 而不是 hidden：收起时里面的文件树定位会 scrollIntoView，hidden 容器会被横向滚动 */
        <div
          className={`flex-shrink-0 overflow-clip ${panelTransition}`}
          style={{ width: showSecondary ? `${secondaryPanelWidth}px` : '0px' }}
        >
          <div
            className="h-full overflow-y-auto overflow-x-hidden bg-bg-sidebar glass-pane"
            style={{ width: `${secondaryPanelWidth}px` }}
          >
            {secondary}
          </div>
        </div>
      )}

      {/* Floating Sidebar — overlay when file preview is active */}
      {showFloatingSidebar && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/10"
            onClick={toggleSidebar}
          />
          <div
            className="fixed top-[var(--titlebar-h)] bottom-0 left-0 z-50 flex animate-in slide-in-from-left duration-200"
            style={{ width: `${sidebarWidth}px` }}
          >
            <div className="flex-1 h-full overflow-y-auto bg-bg-sidebar glass-pane
              border-r border-border-subtle shadow-lg">
              {sidebar}
            </div>
          </div>
        </>
      )}

      {/* Floating Secondary Panel — overlay when file preview is active */}
      {secondary && showFloatingSecondary && (
        <>
          {/* Backdrop — click to dismiss */}
          <div
            className="fixed inset-0 z-40 bg-black/10"
            onClick={toggleSecondaryPanel}
          />
          {/* Floating panel — anchored to right edge */}
          <div
            className="fixed top-[var(--titlebar-h)] bottom-0 right-0 z-50 flex animate-in slide-in-from-right duration-200"
            style={{ width: `${secondaryPanelWidth}px` }}
          >
            <div className="flex-1 h-full overflow-y-auto overflow-x-hidden bg-bg-sidebar glass-pane
              border-l border-border-subtle shadow-lg">
              {secondary}
            </div>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
