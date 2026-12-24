import { Bot, Compass, Layers3, LayoutGrid, Map, Move3d, RotateCcw, Truck } from 'lucide-react';
import { useAppStore } from '@/lib/store';

const PRESET_ICON: Record<string, React.ReactNode> = {
  overview: <Map size={15} />,
  asrs: <Layers3 size={15} />,
  picking: <LayoutGrid size={15} />,
  inbound: <Bot size={15} />,
  agv: <Truck size={15} />,
  top: <Move3d size={15} />,
};

export function BottomDock({ left, right }: { left?: React.ReactNode; right?: React.ReactNode }) {
  const site = useAppStore((s) => s.site);
  const activePreset = useAppStore((s) => s.activePreset);
  const goPreset = useAppStore((s) => s.goPreset);
  const autoRotate = useAppStore((s) => s.autoRotate);
  const setAutoRotate = useAppStore((s) => s.setAutoRotate);
  const selectedDevice = useAppStore((s) => s.selectedDeviceId);
  const devices = useAppStore((s) => s.devices);
  const clearSelection = useAppStore((s) => s.clearSelection);

  const cameras = (site?.cameras ?? []).filter((c) => PRESET_ICON[c.id]);
  const selectedName = devices.find((d) => d.id === selectedDevice)?.name;
  return (
    <div className="bottom-dock-wrap">
      {left ?? null}
      <div className="bottom-dock glass-pill" role="navigation" aria-label="相机视角">
        <span className="dock-label">视角 <i>VIEW</i></span>
        <div className="dock-items">
          {cameras.map((c) => (
            <button key={c.id} className={`dock-item ${activePreset === c.id ? 'is-active' : ''}`} onClick={() => goPreset(c.id)} title={c.description}>
              {PRESET_ICON[c.id]}
              <span>{c.label}</span>
            </button>
          ))}
        </div>
        <span className="dock-sep" />
        <button className={`dock-item dock-item--ghost ${autoRotate ? 'is-active' : ''}`} onClick={() => setAutoRotate(!autoRotate)} title="自动环绕巡航">
          <Compass size={15} />
          <span>巡航</span>
        </button>
        <button
          className="dock-item dock-item--ghost"
          onClick={() => {
            if (selectedDevice) clearSelection();
            goPreset('overview');
          }}
          title="重置到全景总览"
        >
          <RotateCcw size={14} />
        </button>
      </div>
      {selectedName && (
        <div className="focus-chip">
          <span className="focus-chip__dot" />
          设备聚焦 <b>{selectedName}</b>
          <button onClick={() => clearSelection()}>退出</button>
        </div>
      )}
      {right ?? null}
    </div>
  );
}
