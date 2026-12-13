import { useState } from 'react';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface RainfallChartProps {
  monthlyMm: number[];
  monsoonPct: number;
  annualMm: number;
}

export function RainfallChart({ monthlyMm, monsoonPct, annualMm }: RainfallChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const values = monthlyMm.length === 12 ? monthlyMm : Array(12).fill(0);
  const maxVal = Math.max(...values, 100);
  const yCeiling = Math.ceil(maxVal / 100) * 100;

  const chartW = 480;
  const chartH = 124;
  const padLeft = 36;
  const padRight = 8;
  const padTop = 10;
  const padBottom = 22;
  const plotW = chartW - padLeft - padRight;
  const plotH = chartH - padTop - padBottom;
  const barStep = plotW / 12;
  const barW = Math.max(14, barStep - 10);

  const ticks = [0, Math.round(yCeiling / 2), yCeiling];

  return (
    <div className="rounded-[12px] border border-[rgba(20,22,25,0.10)] bg-white px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-[#6c7380]">
        <span>30-year monthly rainfall normal (mm)</span>
        <span className="font-mono-tabular text-[#434954]">
          {hoveredIdx !== null
            ? `${MONTHS[hoveredIdx]}: ${values[hoveredIdx]} mm`
            : `${annualMm} mm/yr · ${monsoonPct}% Jun–Sep`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${chartW} ${chartH}`}
        className="h-[124px] w-full select-none"
        role="img"
        aria-label={`Monthly rainfall bar chart totalling ${annualMm} mm per year`}
      >
        {ticks.map((t) => {
          const y = padTop + plotH - (t / yCeiling) * plotH;
          return (
            <g key={t}>
              <line
                x1={padLeft}
                x2={chartW - padRight}
                y1={y}
                y2={y}
                stroke="rgba(20,22,25,0.07)"
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="9.5"
                fill="#6c7380"
                className="font-mono-tabular"
              >
                {t}
              </text>
            </g>
          );
        })}

        {values.map((val, idx) => {
          const isMonsoon = idx >= 5 && idx <= 8;
          const h = Math.max(2, (val / yCeiling) * plotH);
          const x = padLeft + idx * barStep + (barStep - barW) / 2;
          const y = padTop + plotH - h;
          const isHovered = hoveredIdx === idx;

          return (
            <g
              key={MONTHS[idx]}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={3.5}
                fill={isMonsoon ? '#1d4ed8' : '#cbd5e1'}
                opacity={hoveredIdx === null || isHovered ? 1 : 0.65}
              />
              <text
                x={x + barW / 2}
                y={chartH - 5}
                textAnchor="middle"
                fontSize="9.5"
                fill={isMonsoon ? '#141619' : '#6c7380'}
                fontWeight={isMonsoon ? 600 : 400}
              >
                {MONTHS[idx]}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
