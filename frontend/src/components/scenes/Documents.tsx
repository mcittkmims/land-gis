export function BrowserCheck() {
  return <>
    <rect x="83" y="30" width="286" height="173" rx="17" fill="var(--edge)"/>
    <rect x="83" y="23" width="286" height="173" rx="17" fill="var(--paper)"/>
    <path fill="var(--blue)" d="M83 66V40q0-17 17-17h252q17 0 17 17v26Z"/>
    {[107, 127, 147].map(x => <circle key={x} cx={x} cy="45" r="6" fill="white"/>)}
    <rect x="171" y="36" width="94" height="18" rx="9" fill="var(--glint)"/>

    <rect x="98" y="80" width="254" height="102" rx="7" fill="var(--grass)"/>
    <path fill="var(--straw)" d="M147 80h57l-25 102h-53Z"/>
    <path fill="var(--leaf)" d="M98 124l40-11-12 69h-21q-7 0-7-7Zm106-44h65l-19 51-57-8Z"/>
    <path fill="none" stroke="var(--paper)" strokeWidth="5" d="M98 125l72-22 81 29 56-6M204 80l-25 102"/>
    <path fill="none" stroke="var(--water)" strokeWidth="13" d="M116 80q0 60 68 67c42 4 65 15 65 35"/>

    <g transform="translate(319 111)">
      <g transform="rotate(38)">
        <path stroke="var(--ink)" strokeWidth="18" d="M63 0h33"/>
        <rect x="84" y="-14" width="69" height="28" rx="10" fill="var(--frame)"/>
        <path stroke="var(--metal)" strokeWidth="5" strokeLinecap="round" d="M99-6h42"/>
        <path stroke="var(--gold)" strokeWidth="8" d="M88-14v28"/>
      </g>
      <circle r="71" fill="var(--ink)"/>
      <circle r="60" fill="var(--glass-sky)" stroke="var(--gold)" strokeWidth="5"/>
      <path fill="none" stroke="white" opacity=".8" strokeWidth="6" strokeLinecap="round" d="M-49-7q4-26 29-37"/>
      <path fill="var(--paper)" d="M0-39q15 11 35 13C35 10 31 25 0 42-31 25-35 10-35-26Q-15-28 0-39Z"/>
      <path stroke="var(--warning-ink)" strokeWidth="10" strokeLinecap="round" d="M-12-13l24 24m0-24-24 24"/>
    </g>
  </>;
}

export function ExpiredTicket() {
  const ticket = 'M93 50q0-8 8-8h225a10 10 0 0 0 20 0h73q8 0 8 8v41a23 23 0 0 0 0 46v41q0 8-8 8h-73a10 10 0 0 0-20 0H101q-8 0-8-8v-41a23 23 0 0 0 0-46Z';
  return <>
    <g transform="rotate(-7 260 114)">
      <path d={ticket} fill="var(--edge)" transform="translate(0 7)"/>
      <path d={ticket} fill="var(--paper)"/>
      <path fill="var(--gold)" d="M346 42h73q8 0 8 8v41a23 23 0 0 0 0 46v41q0 8-8 8h-73q0-10-10-10V52q10 0 10-10Z"/>
      <path stroke="var(--navy)" strokeDasharray="8 7" strokeWidth="3" d="M336 54v120"/>
      <path stroke="var(--navy)" strokeWidth="32" strokeDasharray="3 4 8 4 3 7 3 3" d="M370 61v106"/>
      <path stroke="var(--slate)" strokeLinecap="round" strokeWidth="5" d="M132 65h78m10 0h35m8 0h46M132 162h27m10 0h88m10 0h42"/>
      <g transform="rotate(4 216 114)" fill="var(--warning-ink)">
        <rect x="122" y="83" width="190" height="62" rx="5" fill="none" stroke="var(--warning-ink)" strokeWidth="6"/>
        <text x="217" y="127" textAnchor="middle" fontSize="36" fontWeight="800" letterSpacing="1">EXPIRED</text>
      </g>
    </g>
  </>;
}

export function SearchCooldown() {
  return <>
    <g transform="rotate(-4 260 112)">
      <rect x="105" y="72" width="347" height="92" rx="46" fill="var(--edge)"/>
      <rect x="105" y="65" width="347" height="92" rx="46" fill="var(--paper)"/>
      <text x="286" y="122" textAnchor="middle" fill="var(--navy)" fontSize="34" fontWeight="700">Chișinău</text>
      <circle cx="406" cy="111" r="36" fill="var(--gold)"/>
      <g fill="none" stroke="var(--ink)" strokeWidth="6" strokeLinecap="round">
        <circle cx="402" cy="107" r="13"/>
        <path d="M412 117l11 11"/>
      </g>
      <path fill="none" stroke="var(--blue)" strokeWidth="7" strokeLinecap="round" d="M406 45V29m30 23 10-13m-70 13-10-13"/>
    </g>
    <path fill="var(--ink)" stroke="var(--paper)" strokeWidth="5" strokeLinejoin="round"
      d="M417 119l52 34-23 5 13 26-15 7-13-27-16 17Z"/>

    <g transform="translate(128 130) rotate(-12)">
      <path stroke="var(--ink)" strokeWidth="18" d="M0-65v-27M45-49l12-13"/>
      <rect x="-22" y="-104" width="44" height="19" rx="6" fill="var(--gold)"/>
      <rect x="-16" y="-100" width="32" height="4" rx="2" fill="var(--gold-light)"/>
      <rect x="-15" y="-88" width="30" height="14" rx="4" fill="var(--frame)" transform="rotate(42)"/>
      <circle cy="5" r="73" fill="var(--blue-deep)"/>
      <circle r="73" fill="var(--blue)"/>
      <circle r="60" fill="var(--paper)" stroke="var(--ink)" strokeWidth="5"/>
      <path fill="var(--gold)" d="M0 0v-50a50 50 0 0 1 43 75Z"/>
      {[0, 90, 180, 270].map(angle =>
        <path key={angle} transform={`rotate(${angle})`} stroke="var(--navy)" strokeWidth="5" strokeLinecap="round" d="M0-49v7"/>)}
      <path stroke="var(--ink)" strokeWidth="8" strokeLinecap="round" d="M0 0l38 22"/>
      <circle r="10" fill="var(--ink)"/>
    </g>
  </>;
}
