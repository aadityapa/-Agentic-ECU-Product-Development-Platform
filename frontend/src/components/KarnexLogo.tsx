import logo from "../assets/karnex-logo.png";

/** The KARNEX logo (wordmark with the orange arrow, "Excellence In Motion"). It stands in for the
 *  studio's name, so its text alternative is the name. */
export function KarnexLogo({ className = "", alt = "KARNEX AI Studio" }: { className?: string; alt?: string }) {
  return <img src={logo} alt={alt} className={`brandlogo ${className}`.trim()} width={292} height={74} draggable={false} />;
}
