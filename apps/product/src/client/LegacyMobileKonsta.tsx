import { useEffect, useState, type ReactNode } from "react";

type KonstaModule = typeof import("./legacy-mobile-konsta-bundle");

let cachedKonsta: KonstaModule | undefined;
let konstaPromise: Promise<KonstaModule> | undefined;

function loadKonsta(): Promise<KonstaModule> {
  if (cachedKonsta !== undefined) return Promise.resolve(cachedKonsta);
  if (konstaPromise === undefined) {
    konstaPromise = import("./legacy-mobile-konsta-bundle").then((konsta) => {
      cachedKonsta = konsta;
      return konsta;
    }, (error: unknown) => {
      konstaPromise = undefined;
      throw error;
    });
  }
  return konstaPromise;
}

function useKonstaModule(): KonstaModule | undefined {
  const [mod, setMod] = useState<KonstaModule | undefined>(() => cachedKonsta);
  useEffect(() => {
    if (mod !== undefined) return;
    let active = true;
    void loadKonsta().then((loaded) => { if (active) setMod(loaded); }, () => undefined);
    return () => { active = false; };
  }, [mod]);
  return mod;
}

export function LegacyMobileProvider({ children }: { children: ReactNode }) {
  const konsta = useKonstaModule();
  if (konsta === undefined) return <>{children}</>;
  const { KonstaProvider } = konsta;
  return <KonstaProvider theme="ios">{children}</KonstaProvider>;
}

export function LegacyMobileWidget({ variant, children }: { variant: "card" | "button" | "chip" | "title"; children?: ReactNode }) {
  const konsta = useKonstaModule();
  if (konsta === undefined) {
    if (variant === "card") return <div className="mobile-card" />;
    if (variant === "button") return <div className="mobile-button">{children}</div>;
    if (variant === "chip") return <span className="mobile-chip">{children}</span>;
    return <div className="mobile-title">{children}</div>;
  }
  if (variant === "card") {
    const MobileCard = konsta.Card;
    return <MobileCard className="mobile-card" contentWrap={false} />;
  }
  if (variant === "button") {
    const MobileButton = konsta.Button;
    return <MobileButton component="div" className="mobile-button" largeIos>{children}</MobileButton>;
  }
  if (variant === "chip") {
    const MobileChip = konsta.Chip;
    return <MobileChip className="mobile-chip">{children}</MobileChip>;
  }
  const MobileTitle = konsta.BlockTitle;
  return <MobileTitle className="mobile-title">{children}</MobileTitle>;
}
