import { useEffect, useId, useRef, useState, type Ref } from "react";
import { ChevronDown, LogOut, Menu, UserCircle } from "lucide-react";
import { BmsApi, type CurrentUserDto } from "@/api/bms";
import { keycloak } from "@/keycloak";
import DashboardNotificationIcons from "@/components/Dashboard/DashboardNotificationIcons";

type TopbarProps = {
  navigation?: {
    openerRef: Ref<HTMLButtonElement>;
    open: boolean;
    onOpen: () => void;
  };
};

export default function Topbar({ navigation }: TopbarProps) {
  const [user, setUser] = useState<CurrentUserDto | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const accountButtonRef = useRef<HTMLButtonElement>(null);
  const accountMenuId = useId();

  /**
   * Loads the logged-in BMS user from the backend.
   *
   * This is used only for showing the display name, email and role label
   * in the top-right user dropdown.
   */
  useEffect(() => {
    let cancelled = false;

    async function loadUser() {
      try {
        const data = await BmsApi.getCurrentUser();

        if (!cancelled) {
          setUser(data);
        }
      } catch (err) {
        console.error("Failed to load current user", err);
      }
    }

    loadUser();

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Closes the user dropdown when clicking outside the menu.
   *
   * This prevents the dropdown from staying open while the user clicks
   * another part of the dashboard.
   */
  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (!menuRef.current) return;

      if (!menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);

    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, []);

  const displayName = user?.name || user?.username || "User";

  const allowedRoles = [
    "ADMIN",
    "BMS_ADMIN",
    "SITE_MANAGER",
    "TECHNICIAN",
    "FACILITY_MANAGER",
  ];

  const rawRole =
    user?.roles
      ?.map((role) => role.replace("ROLE_", ""))
      .find((role) => allowedRoles.includes(role)) || "";

  const roleLabelMap: Record<string, string> = {
    ADMIN: "Admin",
    BMS_ADMIN: "Admin",
    SITE_MANAGER: "Site Manager",
    TECHNICIAN: "Technician",
    FACILITY_MANAGER: "Facility Manager",
  };

  const roleLabel = keycloak.authenticated && keycloak.hasRealmRole("ROOT_ADMIN")
    ? "Root Admin"
    : roleLabelMap[rawRole] || rawRole;
  const welcome = `Welcome ${displayName}${roleLabel ? ` ${roleLabel}` : ""}`;

  async function handleLogout() {
    try {
      await keycloak.logout({
        redirectUri: window.location.origin,
      });
    } catch (err) {
      console.error("Logout failed", err);
    }
  }

  return (
    <header className="bms-topbar relative z-40 flex min-h-16 shrink-0 items-center justify-between gap-2.5 border-b border-white/10 bg-white/5 py-2 text-white backdrop-blur-xl">
      <div className="flex min-w-0 items-center gap-2.5">
        {navigation && (
          <button
            ref={navigation.openerRef}
            type="button"
            aria-label="Open navigation"
            aria-haspopup="dialog"
            aria-controls="app-navigation"
            aria-expanded={navigation.open}
            onClick={navigation.onOpen}
            className="bms-topbar-button inline-flex rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 min-[1280px]:hidden"
          >
            <Menu className="size-5" />
          </button>
        )}
        <h1 className="min-w-0 text-sm leading-tight font-semibold sm:text-lg">
          Building Management System
        </h1>
      </div>

      <div className="flex min-w-0 shrink-0 items-center gap-2">
        {/* 
          Dashboard notification icons:
          - Bell icon shows failure/open-alert count.
          - Message icon shows message/action count.
          - Each dropdown item links to the relevant dashboard/site location.
        */}
        <DashboardNotificationIcons />

        <div
          className="sm:relative"
          ref={menuRef}
          onKeyDown={event => {
            if (event.key !== "Escape" || !menuOpen) return;
            setMenuOpen(false);
            accountButtonRef.current?.focus();
          }}
        >
          <button
            ref={accountButtonRef}
            type="button"
            aria-label={user ? welcome : "Account"}
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? accountMenuId : undefined}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="bms-topbar-button inline-flex gap-2 rounded-xl border border-white/10 bg-white/5 transition hover:bg-white/10"
          >
            <span className="hidden max-w-52 truncate text-sm text-slate-300 lg:inline">
              {user ? welcome : "Loading..."}
            </span>

            <UserCircle className="size-5 shrink-0 text-slate-300" />

            <ChevronDown
              className={`hidden size-4 shrink-0 text-slate-400 transition-transform duration-300 lg:block ${
                menuOpen ? "rotate-180" : ""
              }`}
            />
          </button>

          {menuOpen && <div id={accountMenuId} className="bms-topbar-popover z-[9999] w-64 overflow-y-auto rounded-2xl border border-white/10 bg-slate-900/95 shadow-2xl backdrop-blur-xl [overflow-wrap:anywhere]">
            <div className="border-b border-white/10 px-4 py-3">
              <p className="text-sm font-medium text-white">{displayName}</p>

              <p className="text-xs text-slate-400">
                {user?.email || "No email"}
              </p>

              {roleLabel && (
                <p className="mt-1 text-xs text-cyan-300">{roleLabel}</p>
              )}
            </div>

            <div className="p-2">
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm text-red-300 transition hover:bg-red-500/10"
              >
                <LogOut className="h-4 w-4" />
                Logout
              </button>
            </div>
          </div>}
        </div>
      </div>
    </header>
  );
}
