// SPDX-License-Identifier: AGPL-3.0-only

export interface WidgetStrings {
  statusConnectedWa: string;
  statusAssistantActive: string;
  statusOffline: string;
  closeChat: string;
  placeholder: string;
  send: string;
  triggerTitle: string;
  welcomeHeader: string;
  themeToLight: string;
  themeToDark: string;
  typingSuffix: string;
  assistantDefaultName: string;
  defaultWelcome: string;
  defaultAway: string;
  offlineFormTitle: string;
  offlineNameLabel: string;
  offlineNamePlaceholder: string;
  offlineContactLabel: string;
  offlineContactPlaceholder: string;
  offlineSubmitBtn: string;
  offlineSubmittingBtn: string;
  offlineSuccessText: string;
  offlineValidationError: string;
  offlineSaveError: string;
}

const ID_STRINGS: WidgetStrings = {
  statusConnectedWa: 'Terhubung via WhatsApp',
  statusAssistantActive: 'Asisten Toko Siaga 24/7',
  statusOffline: 'Tim sedang di luar jam layanan',
  closeChat: 'Tutup Chat',
  placeholder: 'Ketik pesan Anda...',
  send: 'Kirim',
  triggerTitle: 'Bantuan Layanan Pelanggan',
  welcomeHeader: 'Pusat Bantuan Resmi',
  themeToLight: 'Beralih ke Mode Terang',
  themeToDark: 'Beralih ke Mode Gelap',
  typingSuffix: 'sedang mengetik...',
  assistantDefaultName: 'Asisten Toko',
  defaultWelcome:
    'Halo! Selamat datang di layanan bantuan kami. Silakan tinggalkan pertanyaan Anda, tim kami siap membantu.',
  defaultAway:
    'Saat ini tim kami sedang di luar jam operasional. Silakan tinggalkan kontak Anda agar kami dapat segera menghubungi kembali.',
  offlineFormTitle: 'Tinggalkan kontak Anda agar tim kami dapat segera menghubungi:',
  offlineNameLabel: 'Nama Lengkap',
  offlineNamePlaceholder: 'Contoh: Budi Santoso',
  offlineContactLabel: 'Email atau Nomor WhatsApp',
  offlineContactPlaceholder: 'Contoh: 081234567890 atau nama@email.com',
  offlineSubmitBtn: 'Kirim Kontak',
  offlineSubmittingBtn: 'Mengirim...',
  offlineSuccessText: 'Terima kasih! Data Anda telah kami catat. Tim kami akan segera menghubungi Anda.',
  offlineValidationError: 'Mohon isi nama dan kontak email atau WhatsApp Anda terlebih dahulu.',
  offlineSaveError: 'Belum dapat menyimpan kontak saat ini. Silakan coba sesaat lagi.',
};

const EN_STRINGS: WidgetStrings = {
  statusConnectedWa: 'Connected via WhatsApp',
  statusAssistantActive: '24/7 Store Assistant Active',
  statusOffline: 'Team is currently offline',
  closeChat: 'Close Chat',
  placeholder: 'Type your message...',
  send: 'Send',
  triggerTitle: 'Live Customer Support',
  welcomeHeader: 'Official Support Desk',
  themeToLight: 'Switch to Light Mode',
  themeToDark: 'Switch to Dark Mode',
  typingSuffix: 'is typing...',
  assistantDefaultName: 'Store Assistant',
  defaultWelcome:
    'Hello! Welcome to our support desk. Please leave your question and our team will assist you shortly.',
  defaultAway:
    'Our team is currently outside operating hours. Please leave your contact details so we can reach back soon.',
  offlineFormTitle: 'Leave your contact details so our team can get back to you:',
  offlineNameLabel: 'Full Name',
  offlineNamePlaceholder: 'E.g. Alex Morgan',
  offlineContactLabel: 'Email or WhatsApp Number',
  offlineContactPlaceholder: 'E.g. +6281234567890 or name@email.com',
  offlineSubmitBtn: 'Submit Contact',
  offlineSubmittingBtn: 'Sending...',
  offlineSuccessText: 'Thank you! We have received your details and our team will reach out shortly.',
  offlineValidationError: 'Please enter both your name and an email or WhatsApp contact.',
  offlineSaveError: 'Could not save your contact right now. Please try again shortly.',
};

export function getWidgetStrings(lang?: string): WidgetStrings {
  return lang === 'en' ? EN_STRINGS : ID_STRINGS;
}

