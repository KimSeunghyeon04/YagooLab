import { useEffect, useRef } from "react";

// A pointer passing across the list should not start a request for every row.
// Immediate clicks are handled by the destination page.
export function useReadIntent() {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function clear() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }
  useEffect(() => clear, []);
  return (prepare: () => void) => {
    function schedule() {
      clear();
      timer.current = setTimeout(prepare, 50);
    }
    return {
      onPointerEnter: schedule,
      onFocus: schedule,
      onPointerLeave: clear,
      onBlur: clear,
      onClickCapture: clear,
    };
  };
}
