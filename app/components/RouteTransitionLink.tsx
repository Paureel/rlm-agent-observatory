"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentProps, type MouseEvent } from "react";

type RouteTransitionLinkProps = ComponentProps<typeof Link>;

export function RouteTransitionLink({ href, onClick, ...props }: RouteTransitionLinkProps) {
  const timer = useRef<number | null>(null);
  const router = useRouter();

  useEffect(() => {
    document.documentElement.removeAttribute("data-route-leaving");
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    document.documentElement.setAttribute("data-route-leaving", "true");
    const destination = typeof href === "string" ? href : href.pathname ?? "/";
    timer.current = window.setTimeout(() => router.push(destination), 130);
  };

  return <Link href={href} {...props} onClick={handleClick} />;
}

export default RouteTransitionLink;
