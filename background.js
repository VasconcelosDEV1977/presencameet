// Background Service Worker — Meet Lista de Presença
// Necessário para MV3, mas sem lógica pesada aqui.

chrome.runtime.onInstalled.addListener(() => {
  console.log("[MeetPresença] Extensão instalada/atualizada.");
});
