import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { X } from "lucide-react";

import Sidebar from "./Sidebar";
import Topbar from "./Topbar";

interface Props {
  children: ReactNode;
}

export default function AppLayout({ children }: Props) {
  const location = useLocation();
  const drawerRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const desktopNavRef = useRef<HTMLDivElement>(null);
  const [navigationOpen, setNavigationOpen] = useState(false);

  useEffect(() => {
    drawerRef.current?.close();
  }, [location]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    function handleResize() {
      if (desktop.matches) drawerRef.current?.close();
    }
    desktop.addEventListener("change", handleResize);
    return () => desktop.removeEventListener("change", handleResize);
  }, []);

  function openNavigation() {
    const drawer = drawerRef.current;
    if (!drawer || drawer.open || !openerRef.current?.getClientRects().length) return;
    drawer.showModal();
    setNavigationOpen(true);
  }

  function restoreNavigationFocus() {
    setNavigationOpen(false);
    if (openerRef.current?.getClientRects().length) {
      openerRef.current.focus();
      return;
    }
    const desktopNav = desktopNavRef.current;
    const nextFocus = desktopNav?.querySelector<HTMLElement>('[aria-current="page"]')
      ?? desktopNav?.querySelector<HTMLElement>("a[href], button");
    nextFocus?.focus();
  }

  function containDrawerFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)"))
      .filter(element => element.getClientRects().length > 0);
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) return;
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  return (
    <div className="bms-dashboard-bg flex h-dvh w-full overflow-hidden text-slate-100">
      <div ref={desktopNavRef} className="hidden h-full w-64 shrink-0 min-[1280px]:block">
        <Sidebar />
      </div>

      <dialog
        id="app-navigation"
        ref={drawerRef}
        aria-label="Application navigation"
        className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-64 max-w-[calc(100%_-_2rem)] overflow-hidden bg-transparent text-slate-100 backdrop:bg-slate-950/70"
        onClose={restoreNavigationFocus}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onKeyDown={containDrawerFocus}
      >
        <Sidebar
          headerAction={
            <button
              type="button"
              aria-label="Close navigation"
              className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300"
              onClick={() => drawerRef.current?.close()}
            >
              <X className="size-5" />
            </button>
          }
          onNavigate={() => drawerRef.current?.close()}
        />
      </dialog>

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar navigation={{ openerRef, open: navigationOpen, onOpen: openNavigation }} />

        <main className="bms-dashboard-shell min-w-0 flex-1 overflow-auto overscroll-contain">
          {children}
        </main>
      </div>
    </div>
  );
}
