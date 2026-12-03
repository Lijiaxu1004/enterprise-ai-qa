import React, { useState } from "react";

interface BeforeAfterSliderProps {
  beforeUrl: string;
  afterUrl: string;
  label: string;
}

export function BeforeAfterSlider({
  beforeUrl,
  afterUrl,
  label
}: BeforeAfterSliderProps) {
  const [splitPct, setSplitPct] = useState(50);

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#475569", marginBottom: 6 }}>
        <span>修复前（Before）</span>
        <span>修复后（After）· 当前卷帘 {splitPct}%</span>
      </div>
      <div className="slider-stage" aria-label={`修复前后对比：${label}`}>
        <img src={afterUrl} alt={`${label} 修复后`} className="slider-img" />
        <img
          src={beforeUrl}
          alt={`${label} 修复前`}
          className="slider-img"
          style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
        />
        <div className="slider-divider" style={{ left: `${splitPct}%` }} />
      </div>
      <input
        type="range"
        aria-label="修复前后卷帘对比滑块"
        min={0}
        max={100}
        value={splitPct}
        onChange={(e) => setSplitPct(Number(e.target.value))}
        style={{ width: "100%", maxWidth: 520, marginTop: 8 }}
      />
    </div>
  );
}
