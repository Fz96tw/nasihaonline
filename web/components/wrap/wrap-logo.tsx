import Image from "next/image";

/**
 * The NASIHA logo in a white circle (it's navy on white, and the wrap's
 * card and slides are dark gradients). One size class for the circle;
 * the logo fills it with even padding.
 */
export function WrapLogo({ className = "h-10 w-10 p-2" }: { className?: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-white shadow-sm ${className}`}>
      <Image src="/images/nasihalogo-cropped.png" alt="NASIHA" width={296} height={334} className="h-full w-auto" />
    </span>
  );
}
