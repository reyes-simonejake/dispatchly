import { useEffect, useRef } from "react";

/** Whether the component is still mounted: read it when an answer arrives, to choose between showing it and a toast. */
export function useOnScreen() {
  const on = useRef(true);
  useEffect(() => {
    on.current = true;
    return () => {
      on.current = false;
    };
  }, []);
  return on;
}
