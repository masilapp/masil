"use client";

import { useEffect, useState } from "react";

/** 처음 열 때 마운트하고, 닫힐 때 시트가 종료 애니메이션을 재생하도록 유지한다. */
export function useMountOnOpen(open: boolean) {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (open) setOpened(true);
  }, [open]);
  return open || opened;
}
