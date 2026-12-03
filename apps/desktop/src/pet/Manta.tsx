import { useId } from "react";
import type { Finish, Markings } from "./config";

// The roots stay anchored while the crest travels from the middle of a fin to its tip.
export function mantlePath(base: number, tip: number, bank = 0, tuck = 0) {
  return `M80 59
    C64 59 52 ${73 + base} 34 ${69 + base}
    C${19 + tuck} ${66 + tip + bank} ${7 + tuck} ${54 + tip + bank} ${8 + tuck} ${65 + tip + bank}
    C${10 + tuck} ${83 + tip + bank} 29 ${96 + base} 50 101
    C64 105 64 115 75 116 Q80 115 85 116
    C96 115 96 105 110 101
    C131 ${96 + base} ${150 - tuck} ${83 + tip - bank} ${152 - tuck} ${65 + tip - bank}
    C${153 - tuck} ${54 + tip - bank} ${141 - tuck} ${66 + tip - bank} 126 ${69 + base}
    C108 ${73 + base} 96 59 80 59Z`;
}

export function Manta({ color, finish, markings }: { color: string; finish: Finish; markings: Markings }) {
  const sheen = useId();
  const pigment = Number.parseInt(color.slice(1), 16);
  const lightness = .2126 * (pigment >> 16) + .7152 * ((pigment >> 8) & 255) + .0722 * (pigment & 255);
  const eyeColor = lightness > 160 ? "#20232a" : "#fff";
  return (
    <svg aria-hidden="true" viewBox="0 0 160 160" width="100%" height="100%" style={{ color }}>
      <defs>
        <clipPath id={sheen + "-shore"}><path d="M-20 -20 H180 V125 Q80 132 -20 125Z"/></clipPath>
        <radialGradient id={sheen + "-lagoon"} cx=".46" cy=".35" r=".72">
          <stop stopColor="#174d61" /><stop offset=".64" stopColor="#439499"/>
          <stop offset=".89" stopColor="#a8e4d8"/><stop offset="1" stopColor="#285c6d"/>
        </radialGradient>
        <linearGradient id={sheen} x1="0" y1="0" x2=".25" y2="1">
          <stop stopColor="white" stopOpacity={finish === "glass" ? ".35" : ".14"} />
          <stop offset=".42" stopColor="white" stopOpacity=".025"/>
          <stop offset=".78" stopColor="black" stopOpacity=".13"/>
          <stop offset="1" stopColor="#bbebe8" stopOpacity=".24"/>
        </linearGradient>
      </defs>
      <g className="manta-pool">
        <path d="M23 126 C24 120 51 118 70 119 C94 120 110 114 130 120 C150 127 134 134 107 136 C83 138 64 134 47 135 C28 135 17 131 23 126Z"
          fill={`url(#${sheen}-lagoon)`} stroke="#c5f7ee" strokeWidth="1.3"/>
        <g className="manta-underwater">
          <use href={"#" + sheen + "-body"} transform="translate(60 117) scale(.25 .11)" fill="#0a3a46"/>
        </g>
        <path d="M31 127 Q41 123 55 124 M103 132 Q121 132 129 127" fill="none" stroke="#e2fff5" opacity=".83" strokeLinecap="round"/>
      </g>
      <g className="manta-waterline" clipPath={`url(#${sheen}-shore)`}>
      <g className="manta-dive-body">
      <g className="manta-approach">
      <g className="manta-pose" fill="currentColor">
        <path className="manta-tail" d="M72 74 C75 58 91 53 95 40 Q99 29 90 22 Q89 20 92 21 C110 31 104 47 94 58 Q86 69 88 80Z" />
        <path className="manta-mantle" id={sheen + "-body"} d={mantlePath(0, 0)} />
        <use href={"#" + sheen + "-body"} fill={`url(#${sheen})`} />
        {markings === "spots" && <g fill="white" opacity=".4"><circle cx="47" cy="86" r="2"/><circle cx="53" cy="89" r="1.25"/><circle cx="113" cy="86" r="2"/><circle cx="107" cy="89" r="1.25"/></g>}
        {markings === "tide" && <path d="M41 83 Q48 89 55 90 M105 90 Q112 89 119 83" fill="none" stroke="white" opacity=".45" strokeWidth="2" strokeLinecap="round"/>}
        <g className="manta-forehead">
        <g className="manta-gaze" stroke={eyeColor} strokeLinecap="round" strokeWidth="4.8">
          <path className="manta-eyes" d="M69 92 l1 5 M90 92 l1 5"/>
          <path className="manta-grin" d="M65 97 Q69 87 74 95 M86 95 Q91 87 95 97" fill="none"/>
        </g>
        </g>
        <path className="manta-glint" d="M84 66 Q90 67 93 71" fill="none" stroke="white" strokeWidth={finish === "glass" ? 3 : 1.6} opacity={finish === "glass" ? .88 : .32} strokeLinecap="round"/>
      </g>
      </g>
      </g>
      </g>
      <g className="manta-glass" transform="translate(0 10)" fill="none" strokeLinecap="round">
        <circle className="manta-glass-wave" cx="80" cy="116" r="10" stroke="#caeee9" strokeWidth="2.2" strokeDasharray="36 8 20 12" />
        <g className="manta-contact">
          <ellipse cx="80" cy="116" rx="11" ry="6" fill="#cbefe6" fillOpacity=".46"/>
          <path d="M68 116 Q70 110 77 110 M85 121 Q91 119 92 116" stroke="#f1fffc" strokeWidth="2"/>
        </g>
      </g>
      <g className="manta-splash" fill="none" stroke="#c2f5ee" strokeWidth="1.8" strokeLinecap="round">
        <path className="manta-pearl" fill="#a8e1da" strokeWidth="1" d="M111 94 Q110 98 109 100 A2.8 2.8 0 1 0 114 100Z"/>
        <ellipse className="manta-wake" cx="80" cy="128" rx="55" ry="9" />
        <path className="manta-spray" d="M48 116 q-4 -3 -4 -6 M110 113 q3 -6 6 -7 M120 119 l3 -2"/>
      </g>
    </svg>
  );
}
