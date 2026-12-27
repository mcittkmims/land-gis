export function Unplugged() {
  return <>
    <g fill="none" strokeLinecap="round">
      <path stroke="var(--wire)" strokeWidth="18" d="M47 52c0 57 5 80 62 80m302-25q62-1 62-61"/>
    </g>
    <g transform="rotate(-8 169 123)">
      <path stroke="var(--ink)" strokeWidth="32" d="M95 123h48"/>
      <path stroke="var(--metal)" strokeWidth="14" strokeLinecap="round" d="M210 103h50m-50 40h50"/>
      <path stroke="var(--glint)" strokeWidth="4" strokeLinecap="round" d="M220 100h40m-40 40h40"/>
      <path fill="var(--blue)" d="M113 123q0-51 59-51h39v102h-39q-59 0-59-51Z"/>
      <path fill="var(--ink)" opacity=".26" d="M113 123q13 27 60 27h38v24h-39q-59 0-59-51Z"/>
      <path stroke="var(--glint)" strokeWidth="7" strokeLinecap="round" fill="none" d="M135 102q10-16 39-16"/>
      <rect x="194" y="66" width="22" height="114" rx="7" fill="var(--navy)"/>
    </g>
    <g transform="rotate(-8 351 112)">
      <path stroke="var(--ink)" strokeWidth="32" d="M383 112h41"/>
      <path fill="var(--gold)" d="M316 60h35q56 0 56 52t-56 52h-35Z"/>
      <path fill="var(--gold-shadow)" d="M316 138h43q32 0 47-22-1 48-55 48h-35Z"/>
      <path stroke="var(--gold-light)" strokeWidth="7" strokeLinecap="round" fill="none" d="M337 74q31-3 44 12"/>
      <ellipse cx="317" cy="112" rx="24" ry="54" fill="var(--paper)" stroke="var(--navy)" strokeWidth="8"/>
      <path stroke="var(--ink)" strokeWidth="9" strokeLinecap="round" d="M314 88v8m0 32v8"/>
    </g>
  </>;
}

export function CrossedTools() {
  const wrench = 'M-95-17H74a47 47 0 0 1 64-27L99-24v30l24 13 39-20a47 47 0 0 1-88 18H-95a34 34 0 1 1 0-34Zm-14 17-9-16h-18l-9 16 9 16h18Z';
  return <>
    <g transform="translate(260 117) rotate(31) scale(.96)">
      <path fill="var(--metal)" d="M-125-8h193v16h-193l-19 4-24-5V-7l24-5Z"/>
      <path stroke="var(--glint)" strokeWidth="5" d="M-126-4H46"/>
      <path fill="var(--gold-shadow)" d="M32-22h100a26 26 0 0 1 0 52H32Z"/>
      <path fill="var(--gold)" d="M32-27h100a24 24 0 0 1 0 48H32Z"/>
      <path stroke="var(--gold-shadow)" strokeWidth="8" strokeLinecap="round" d="M63 5h70"/>
      <path stroke="var(--gold-light)" strokeWidth="7" strokeLinecap="round" d="M63-14h67"/>
      <rect x="28" y="-32" width="20" height="65" rx="7" fill="var(--navy)"/>
    </g>
    <g transform="translate(260 117) rotate(-30) scale(.92)">
      <path fill="var(--ink)" fillRule="evenodd" transform="translate(-4 6)"
        d={wrench}/>
      <path fill="var(--metal)" fillRule="evenodd"
        d={wrench}/>
      <path stroke="var(--glint)" strokeWidth="5" d="M-93-14H76"/>
      <path stroke="var(--navy)" strokeWidth="11" strokeLinecap="round" d="M-73 0H58"/>
    </g>
  </>;
}

export function NoSignal() {
  return <>
    <g fill="none" strokeLinecap="round">
      <path stroke="var(--wire)" strokeWidth="24" d="M122 86a205 205 0 0 1 276 0M162 126a145 145 0 0 1 196 0M202 164a86 86 0 0 1 116 0"/>
      <circle cx="260" cy="187" r="18" fill="var(--gold)"/>
      <path stroke="var(--paper)" strokeWidth="32" d="M160 28l202 163"/>
      <path stroke="var(--warning)" strokeWidth="17" d="M160 28l202 163"/>
    </g>
  </>;
}
