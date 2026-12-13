import { defineMessages } from "../languages";

/** Accessibility labels of the UI primitives and errors raised by the API / desktop layers. */
export default defineMessages({
  "ui.toggleSidebar": { en: "Toggle Sidebar", de: "Seitenleiste ein-/ausblenden", es: "Mostrar u ocultar la barra lateral", fr: "Afficher ou masquer la barre latérale", it: "Mostra o nascondi la barra laterale" },
  "ui.sidebar": { en: "Sidebar", de: "Seitenleiste", es: "Barra lateral", fr: "Barre latérale", it: "Barra laterale" },
  "ui.sidebarDescription": {
    en: "Displays the mobile sidebar.",
    de: "Zeigt die mobile Seitenleiste an.",
    es: "Muestra la barra lateral móvil.",
    fr: "Affiche la barre latérale mobile.",
    it: "Mostra la barra laterale mobile.",
  },
  "api.unreachable": {
    en: "Backend unreachable — is the VoiceCraft server running?",
    de: "Backend nicht erreichbar – läuft der VoiceCraft-Server?",
    es: "No se puede conectar con el backend: ¿está en marcha el servidor de VoiceCraft?",
    fr: "Backend injoignable — le serveur VoiceCraft est-il démarré ?",
    it: "Backend non raggiungibile: il server di VoiceCraft è in esecuzione?",
  },
  "api.invalidInput": { en: "invalid input", de: "ungültige Eingabe", es: "entrada no válida", fr: "saisie invalide", it: "input non valido" },
  "tauri.desktopOnly": {
    en: "Only available in the desktop app.",
    de: "Nur in der Desktop-App verfügbar.",
    es: "Solo disponible en la aplicación de escritorio.",
    fr: "Disponible uniquement dans l'application de bureau.",
    it: "Disponibile solo nell'app desktop.",
  },
});
