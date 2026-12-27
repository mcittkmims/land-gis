export function Fork() {
  return <>
    <g transform="translate(-6 0) scale(1.06)">
      <path fill="var(--navy)" d="M247 196V28h18v168Z"/>
      <path fill="var(--metal)" d="M250 196V28h6v168Z"/>
      <g transform="rotate(4 256 65)">
        <path fill="var(--blue)" stroke="var(--navy)" strokeWidth="7" strokeLinejoin="round" d="M118 63l28-26h177v52H146Z"/>
        <path fill="none" stroke="white" strokeWidth="2" d="M120 63l26-25h176v50H146Z"/>
        <text x="226" y="72" textAnchor="middle" fontSize="25" letterSpacing="1" fontWeight="700" fill="white">CHIȘINĂU</text>
      </g>
      <g transform="rotate(-5 256 124)">
        <path fill="var(--paper)" stroke="var(--navy)" strokeWidth="6" strokeLinejoin="round" d="M194 98h159l31 27-31 29H194Z"/>
        <path stroke="var(--warning)" strokeWidth="8" strokeLinecap="round" d="M206 147l135-42"/>
        <text x="277" y="141" fontSize="42" fontWeight="800" textAnchor="middle" fill="var(--navy)">404</text>
      </g>
    </g>
  </>;
}

function Cottage() {
  return <g transform="translate(223 134) scale(.93)">
    <path fill="var(--paper)" d="M-38 0v-26l19-18 22 18V0Z"/>
    <path fill="var(--edge)" d="M2 0v-27h41V0Z"/>
    <path fill="var(--blue-deep)" d="M-45-25l26-23h50l18 24H0l-19-17-19 16Z"/>
    <path fill="var(--blue)" d="M-19-48h50l16 21H5Z"/>
    <path fill="var(--ink)" d="M9-46h6v-10H9Z"/>
    <path fill="var(--blue)" d="M-38-4h81V0h-81Zm5-16h11v14h-11zm16 0h11v14h-11Zm-5-12h6v5h-6Z"/>
    <path fill="var(--window)" d="M-31-18h7v10h-7zm16 0h7v10h-7zm25-1h8v14h-8zm17 0h9V0h-9Z"/>
    <path stroke="var(--paper)" strokeWidth="2" d="M4-22V0m18-22V0m19-22V0"/>
  </g>;
}

export function PropertySign() {
  return <>
    <g transform="translate(35 -12) scale(1.12)">
      <path fill="var(--frame)" d="M120 193V25h19v168ZM97 38h202v17H97Z"/>
      <path fill="var(--ink)" d="M132 193V54h7v139ZM97 51h202v5H97Z"/>
      <path stroke="var(--wire)" strokeWidth="4" fill="none" d="M176 54v23m101-23v23"/>
      <g transform="rotate(-3 225 122)">
        <rect x="151" y="69" width="153" height="106" rx="9" fill="var(--navy)"/>
        <rect x="151" y="66" width="153" height="104" rx="9" fill="var(--paper)"/>
        <path fill="var(--haze)" d="M160 75h135v65H160Z"/>
        <path fill="var(--grass)" d="M160 116l42-13 93 18v19H160Z"/>
        <Cottage/>
        <path fill="var(--leaf)" d="M269 135q-15-6-1-51 16 45 1 51Z"/>
        <path stroke="var(--navy)" strokeWidth="5" d="M161 150h95m-95 9h68"/>
        <path stroke="var(--paper)" strokeWidth="20" d="M156 167l142-96"/>
        <path stroke="var(--warning)" strokeWidth="11" strokeLinecap="round" d="M156 167l142-96"/>
        <circle cx="178" cy="71" r="3" fill="var(--navy)"/>
        <circle cx="279" cy="71" r="3" fill="var(--navy)"/>
      </g>
    </g>
  </>;
}

export function WarningTriangle() {
  return <g fill="var(--ink)">
    <path fill="var(--gold)" stroke="var(--ink)" strokeWidth="9"
      d="M246 36a16 16 0 0 1 28 0l83 140a16 16 0 0 1-14 24H177a16 16 0 0 1-14-24Z"/>
    <path fill="none" stroke="var(--gold-light)" strokeWidth="5" strokeLinecap="round"
      d="M183 168l72-122q5-9 10 0"/>
    <rect x="249" y="81" width="22" height="61" rx="11"/>
    <circle cx="260" cy="166" r="12"/>
  </g>;
}

export function Survey() {
  return <>
    <path fill="var(--paper)" d="M44 187 111 62l90-35 110 32 95-29 49 145-116 39-148-38-136 28Z"/>
    <path fill="var(--grass)" d="M60 193 117 68l80-31 112 32 91-28 45 129-108 34-146-39Z"/>
    <path fill="var(--straw)" d="M61 192l31-66 60 8-23 43Zm103-24 33-131 61 18-23 120Zm117-20 88-84 50 44-62 80Z"/>
    <path fill="var(--leaf)" d="M108 86l59-9-19 41-54 4Zm124 86 26-75 63 25-20 65Zm105-83 50-44 13-4 13 39Z"/>
    <path stroke="var(--water)" strokeWidth="13" fill="none" d="M135 61q22 46 88 48t55 76"/>
    <path stroke="var(--paper)" strokeWidth="5" fill="none" d="M78 153l79-43 76-4 76 16 93-65m-241 59 4 54m75-68 16-47m55 65 23 83"/>
    <path fill="var(--ink)" opacity=".17" d="M201 27l110 32 28 155-148-38Z"/>
    <path stroke="var(--paper)" strokeWidth="3" opacity=".7" d="M200 29l-9 145M311 60l28 154"/>
    <g transform="translate(344 96) rotate(37)">
      <path stroke="var(--ink)" strokeWidth="15" d="M51 0h93"/>
      <path stroke="var(--frame)" strokeWidth="22" strokeLinecap="round" d="M82 0h61"/>
      <circle r="59" fill="var(--glass-sky)" fillOpacity=".5" stroke="var(--ink)" strokeWidth="10"/>
      <circle r="52" fill="none" stroke="var(--gold)" strokeWidth="3"/>
      <path fill="var(--blue)" fillOpacity=".55" stroke="white" strokeWidth="3" d="M-25 7l13-35 41 12-6 36-24 7-4-12Z"/>
      {[[-25,7],[-12,-28],[29,-16],[23,20],[-1,27],[-5,15]].map(([x,y]) =>
        <circle key={x} cx={x} cy={y} r="4" fill="white"/>)}
      <path stroke="white" opacity=".68" strokeWidth="6" strokeLinecap="round" d="M-37 11a38 38 0 0 1 17-43" fill="none"/>
    </g>
  </>;
}

export function PaperMap() {
  return <>
    <g transform="rotate(-5 148 124)">
      <path fill="var(--paper)" d="M49 188l39-130 91-22 73 23-25 36 19 26-27 29 13 47-66-18-104 22Z"/>
      <path fill="var(--grass)" d="M64 189L96 66l80-20 58 18-22 31 20 26-25 27 13 35-54-14Z"/>
      <path fill="var(--leaf)" d="M99 71l40-9-11 44-39 5Zm36 100 33-46 35 12-24 28Z"/>
      <path fill="var(--straw)" d="M87 123l34-8-19 66-38 8Zm83-17 10-56 54 14-22 31 15 22Z"/>
      <path stroke="var(--water)" strokeWidth="13" fill="none" d="M149 53q6 64 67 50"/>
      <path stroke="var(--paper)" strokeWidth="6" fill="none" d="M76 142l81-29 59 21m-80-13-13 55"/>
      <path fill="var(--ink)" opacity=".15" d="M179 36l73 23-25 36 19 26-27 29 13 47-66-18Z"/>
    </g>
    <g transform="rotate(6 368 129)">
      <path fill="var(--paper)" d="M289 62l83-34 55 18 42 134-83-18-108 41-14-46 27-29-21-31Z"/>
      <path fill="var(--grass)" d="M296 70l75-32 49 15 36 114-70-16-101 39-10-32 29-29-22-32Z"/>
      <path fill="var(--straw)" d="M352 75l68-22 19 62-86 29Z"/>
      <path stroke="var(--water)" strokeWidth="13" fill="none" d="M291 110q62-13 137-27"/>
      <path stroke="var(--paper)" strokeWidth="6" d="M300 134l144-9m-105 50 5-122"/>
      <path fill="var(--ink)" opacity=".18" d="M372 28l55 18 42 134-83-18Z"/>
    </g>
    <path fill="var(--warning-ink)" d="M365 149q-48-53-48-86a48 48 0 1 1 96 0q0 33-48 86"/>
    <path fill="var(--warning)" d="M365 149q-48-53-48-86a48 48 0 0 1 48-48Z"/>
    <circle cx="365" cy="64" r="23" fill="var(--paper)"/>
    <circle cx="365" cy="64" r="16" fill="var(--ink)"/>
  </>;
}
