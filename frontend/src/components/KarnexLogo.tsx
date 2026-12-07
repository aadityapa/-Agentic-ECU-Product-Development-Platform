import logo from "../assets/karnex-logo.svg";

/** The KARNEX logo (white letters, yellow arrow, "Excellence In Motion"), made for the studio's dark
 *  background. It stands in for the studio's name, so its text alternative is the name. */
export function KarnexLogo({ className = "", alt = "KARNEX AI Studio" }: { className?: string; alt?: string }) {
  return <img src={logo} alt={alt} className={`brandlogo ${className}`.trim()} width={824} height={236} draggable={false} />;
}
