import { useEffect, useState } from "react";
import { isTauri, isWebDeployment } from "./api";
import { fetchFormaStatus } from "./formaApi";

export function formaSupported(): boolean {
  return isWebDeployment && !isTauri;
}

export function useFormaStatus(supported: boolean = formaSupported()): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    void fetchFormaStatus().then((value) => {
      if (!cancelled) setEnabled(value);
    });
    return () => {
      cancelled = true;
    };
  }, [supported]);

  return supported && enabled;
}
