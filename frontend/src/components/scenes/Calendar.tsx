import { useId } from 'react';

export function DailyLimit() {
  return <>
    <rect x="132" y="38" width="256" height="169" rx="17" fill="var(--edge)"/>
    <rect x="132" y="32" width="256" height="166" rx="17" fill="var(--paper)"/>
    <path fill="var(--blue)" d="M132 74V49q0-17 17-17h222q17 0 17 17v25Z"/>
    {[158, 209, 260, 311, 362].map(x => <g key={x}>
      <circle cx={x} cy="52" r="9" fill="var(--ink)"/>
      <rect x={x-6} y="14" width="12" height="42" rx="6" fill="var(--paper)"/>
      <path stroke="var(--edge)" strokeWidth="4" strokeLinecap="round" d={`M${x+3} 18v32`}/>
    </g>)}
    {Array.from({length:28}, (_,i) =>
      <rect key={i} x={152+i%7*32} y={87+Math.floor(i/7)*27} width="24" height="19" rx="4"
        fill={i%7 < 5 ? 'var(--metal)' : 'var(--blue)'}/>)}
    <g transform="rotate(-9 300 147)">
      <rect x="223" y="113" width="156" height="68" rx="12" fill="var(--navy)" stroke="var(--paper)" strokeWidth="5"/>
      <text x="301" y="163" textAnchor="middle" fontWeight="800" fontSize="45" fill="var(--gold)">100%</text>
    </g>
  </>;
}

export function TimeUp() {
  const chamber = useId();
  const bulb = 'M-60 29C-60 74-43 78-11 101Q-1 109-11 117C-43 140-60 144-60 190H60C60 144 43 140 11 117Q1 109 11 101C43 78 60 74 60 29Z';
  return <>
    <g transform="translate(260 0)">
      {[-77,77].map(x => <g key={x} transform={`translate(${x} 0)`}>
        <path fill="var(--ink)" d="M-6 27H6v168H-6Z"/>
        <path fill="var(--frame)" d="M-6 27H2v168H-6Z"/>
        <path fill="var(--gold)" d="M-9 27H9v16H-9Zm0 150H9v16H-9Z"/>
        <path stroke="var(--gold-light)" strokeWidth="3" d="M-9 40H9m-18 141H9"/>
      </g>)}

      {/* Both sand levels and the falling grains stay inside one continuous glass bulb. */}
      <defs>
        <clipPath id={chamber}>
          <path d={bulb}/>
        </clipPath>
      </defs>
      <g clipPath={`url(#${chamber})`}>
        <path fill="var(--glass-sky)" d="M-60 29H60v161H-60Z"/>
        <path fill="var(--glint)" d="M-60 29H32Q43 67 0 100L-31 133l-29-25Z"/>
        <path fill="var(--glint)" opacity=".55" d="M-60 190V129l60-17q34 27 38 78Z"/>
        <g fill="var(--gold-shadow)" className="sand-top">
          <path d="M-60 76H60v34H-60Z"/>
          <path fill="var(--gold)" d="M-60 76H21L-4 110H-60Z"/>
        </g>
        {Array.from({length: 15}, (_, i) => (
          <circle key={i} className="sand-grain" cy="108" r="2.6" fill="var(--gold-shadow)"
            style={{ animationDelay: `${i * 120}ms` }}/>
        ))}
        <g className="sand-pile">
          <path fill="var(--gold-shadow)" d="M-64 159Q-41 158-6 137Q0 133 6 137Q41 158 64 159V193H-64Z"/>
          <path fill="var(--gold)" d="M-64 159Q-41 158-6 137Q0 133 6 137L37 190H-64Z"/>
          <path fill="var(--gold-light)" d="M-58 160Q-25 151-4 136L-31 158Z"/>
        </g>
        <path fill="none" stroke="#fff" opacity=".84" strokeWidth="5" strokeLinecap="round"
          d="M-49 43q2 21 18 33m-16 78q4-9 15-16"/>
        <path fill="none" stroke="var(--navy)" opacity=".38" strokeWidth="8"
          d={bulb}/>
      </g>
      {[12,187].map(y => <g key={y} transform={`translate(0 ${y})`}>
        <rect x="-93" width="186" height="20" rx="7" fill="var(--ink)"/>
        <rect x="-93" width="186" height="14" rx="6" fill="var(--frame)"/>
        <path stroke="var(--metal)" strokeWidth="3" strokeLinecap="round" d="M-85 4H85"/>
      </g>)}
    </g>
  </>;
}
