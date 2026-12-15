export function LogoMark({ className, style, label }: { className?: string; style?: React.CSSProperties; label?: string }) {
  return (
    <svg viewBox="803.8 42.3 4061.7 5584.7" className={className} style={style} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <path d="M2834.646,2073.11c1681.213,0 2030.763,-0 2030.763,-0c0,2015.244 -2030.763,3553.835 -2030.763,3553.835l0,-3553.835Z" fill="#3194E0"/>
      <circle cx="2834.646" cy="2073.11" r="2030.763" fill="#3194E0"/>
      <circle cx="2834.646" cy="2073.11" r="1015.381" fill="#1D4869"/>
    </svg>
  );
}
