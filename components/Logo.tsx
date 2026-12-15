import { LogoMark } from "./LogoMark";

/* The logo is the mark alone. `size` is the old text size; the mark is sized
   to read at roughly twice it. */
export function Logo({ size = 22 }: { size?: number; dark?: boolean }) {
  return <LogoMark className="inline-block w-auto" style={{ height: Math.round(size * 2) }} label="940Analytics" />;
}
