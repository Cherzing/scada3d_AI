export function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" fill="none" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id="bm-brand" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFC067" />
          <stop offset="1" stopColor="#E9952C" />
        </linearGradient>
      </defs>
      {/* 底板：深色主题下是近黑块，亮色主题下必须转成深钢蓝，否则顶栏出现黑方块 */}
      <rect x="1" y="1" width="42" height="42" rx="12" fill="#1F2A3A" stroke="rgba(15,23,42,0.16)" />
      <path d="M11 9h5.6v25H11z" fill="#F8FAFC" />
      <path d="M27.4 9H33v25h-5.6z" fill="#F8FAFC" />
      <path d="M16.6 18.1h10.8v6.4H16.6z" fill="url(#bm-brand)" />
      {/* 叠放纸页 */}
      <path d="M32.8 12.2 38 14.8v2.7l-5.2-2.6z" fill="#F2A33A" opacity=".8" />
      <path d="M32.8 16.5 38 19.1v2.7l-5.2-2.6z" fill="#F2A33A" opacity=".48" />
      <path d="M32.8 20.8 38 23.4v2.7l-5.2-2.6z" fill="#F2A33A" opacity=".24" />
      <path d="M11 9h5.6v2.4H11z" fill="#F2A33A" opacity=".9" transform="translate(0 20.6)" />
    </svg>
  );
}

export function BrandLockup() {
  return (
    <div className="brand">
      <BrandMark />
      <div className="brand__text">
        <div className="brand__top">
          <span className="brand__name">HENGAN</span>
          <span className="brand__cn">恒安纸业</span>
          <span className="brand__phase">重庆三期</span>
        </div>
        <div className="brand__sub">
          <span>纸品智能立体库</span>
          <i />
          <span className="brand__en">DIGITAL TWIN · 3D-SCADA</span>
        </div>
      </div>
    </div>
  );
}
