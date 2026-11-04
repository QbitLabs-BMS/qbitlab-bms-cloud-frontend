import Keycloak from "keycloak-js";
import { KEYCLOAK_URL } from "@/utils/config"; 

console.log(">>> KEYCLOAK_URL (runtime) =", KEYCLOAK_URL);

export const keycloak = new Keycloak({
    url: KEYCLOAK_URL,
    realm: "bms",
    clientId: "bms-frontend",
});


// Notify telemetry consumers before a logout redirect, and on session loss.
const sessionLossListeners = new Set<() => void>();
export function onSessionLoss(listener: () => void): () => void {
    sessionLossListeners.add(listener);
    return () => { sessionLossListeners.delete(listener); };
}
function notifySessionLoss() {
    sessionLossListeners.forEach(listener => listener());
}
keycloak.onAuthLogout = notifySessionLoss;
keycloak.onAuthRefreshError = notifySessionLoss;
const logout = keycloak.logout.bind(keycloak);
keycloak.logout = options => {
    notifySessionLoss();
    return logout(options);
};
