import type { LanguageCode } from '../types/intercom';

export interface MobileCopy {
  installBtn: string;
  iosInstallBtn: string;
  iosTitle: string;
  iosSteps: string;
  closeLabel: string;
  mobileSectionTitle: string;
  mobileSectionDesc: string;
  serverUrlLabel: string;
  serverUrlPlaceholder: string;
  serverUrlHint: string;
  serverUrlSave: string;
  serverUrlSaved: string;
  quickCamera: string;
}

export const MOBILE_COPY: Record<LanguageCode, MobileCopy> = {
  fa: {
    installBtn: 'نصب برنامه روی موبایل',
    iosInstallBtn: 'نصب روی آیفون (iOS)',
    iosTitle: 'نصب روی صفحه اصلی آیفون',
    iosSteps: '۱. دکمه Share (اشتراک‌گذاری) پایین مرورگر سافاری را بزنید.\n۲. گزینه Add to Home Screen را انتخاب کنید.',
    closeLabel: 'متوجه شدم',
    mobileSectionTitle: 'نصب موبایل و آدرس سرور (APK / PWA)',
    mobileSectionDesc: 'برنامه را روی گوشی نصب کنید یا در نسخه APK گیت‌هاب، نشانی سرور اینترنتی خود را وارد کنید.',
    serverUrlLabel: 'نشانی سرور اینترنتی (اختیاری برای APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'در مرورگر خالی بگذارید. در فایل APK اندروید، نشانی سرور خود را وارد کنید.',
    serverUrlSave: 'ذخیره آدرس',
    serverUrlSaved: 'ذخیره شد',
    quickCamera: 'دوربین فوری',
  },
  en: {
    installBtn: 'Install Mobile App',
    iosInstallBtn: 'Install on iPhone',
    iosTitle: 'Install on iPhone / iPad',
    iosSteps: '1. Tap the Share button in Safari toolbar.\n2. Scroll down and tap Add to Home Screen.',
    closeLabel: 'Close',
    mobileSectionTitle: 'Mobile App & Server Endpoint',
    mobileSectionDesc: 'Install directly to your phone home screen or configure a custom server URL for Android APK builds.',
    serverUrlLabel: 'Server URL (Optional for APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Leave blank in browser. Set your hosted server URL when running the GitHub-built APK.',
    serverUrlSave: 'Save URL',
    serverUrlSaved: 'Saved',
    quickCamera: 'Quick Snap',
  },
  ar: {
    installBtn: 'تثبيت التطبيق على الجوال',
    iosInstallBtn: 'تثبيت على آيفون',
    iosTitle: 'التثبيت على الشاشة الرئيسية',
    iosSteps: '١. اضغط على زر المشاركة في سفاري.\n٢. اختر إضافة إلى الشاشة الرئيسية.',
    closeLabel: 'إغلاق',
    mobileSectionTitle: 'تطبيق الجوال وعنوان الخادم',
    mobileSectionDesc: 'ثبت التطبيق على هاتفك أو حدد عنوان الخادم لنسخة Android APK.',
    serverUrlLabel: 'عنوان الخادم (اختياري لـ APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'اتركه فارغاً في المتصفح. أدخل رابط الخادم عند استخدام ملف APK.',
    serverUrlSave: 'حفظ',
    serverUrlSaved: 'تم الحفظ',
    quickCamera: 'كاميرا سريعة',
  },
  tr: {
    installBtn: 'Mobil Uygulamayı Yükle',
    iosInstallBtn: 'iPhone’a Yükle',
    iosTitle: 'Ana Ekrana Ekle',
    iosSteps: '1. Safari araç çubuğundaki Paylaş düğmesine dokunun.\n2. Ana Ekrana Ekle seçeneğini seçin.',
    closeLabel: 'Kapat',
    mobileSectionTitle: 'Mobil Kurulum ve Sunucu Adresi',
    mobileSectionDesc: 'Telefonunuza yükleyin veya GitHub APK derlemeleri için sunucu URL’sini ayarlayın.',
    serverUrlLabel: 'Sunucu URL (APK için isteğe bağlı)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Tarayıcıda boş bırakın. GitHub APK kullanırken sunucu adresinizi girin.',
    serverUrlSave: 'Kaydet',
    serverUrlSaved: 'Kaydedildi',
    quickCamera: 'Hızlı Kamera',
  },
  ru: {
    installBtn: 'Установить на телефон',
    iosInstallBtn: 'Установить на iPhone',
    iosTitle: 'Добавить на экран Домой',
    iosSteps: '1. Нажмите кнопку Поделиться в Safari.\n2. Выберите На экран «Домой».',
    closeLabel: 'Закрыть',
    mobileSectionTitle: 'Мобильное приложение и сервер',
    mobileSectionDesc: 'Установите приложение на телефон или укажите URL сервера для Android APK.',
    serverUrlLabel: 'URL сервера (для APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Оставьте пустым в браузере. Укажите адрес сервера при запуске APK из GitHub.',
    serverUrlSave: 'Сохранить',
    serverUrlSaved: 'Сохранено',
    quickCamera: 'Быстрое фото',
  },
  es: {
    installBtn: 'Instalar en el Móvil',
    iosInstallBtn: 'Instalar en iPhone',
    iosTitle: 'Añadir a Pantalla de Inicio',
    iosSteps: '1. Pulsa el botón Compartir en Safari.\n2. Selecciona Añadir a pantalla de inicio.',
    closeLabel: 'Cerrar',
    mobileSectionTitle: 'App Móvil y Servidor',
    mobileSectionDesc: 'Instala la app en tu móvil o configura la URL del servidor para compilaciones APK.',
    serverUrlLabel: 'URL del Servidor (Opcional APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Déjalo vacío en el navegador. Configura tu servidor al usar el APK de GitHub.',
    serverUrlSave: 'Guardar',
    serverUrlSaved: 'Guardado',
    quickCamera: 'Foto Rápida',
  },
  fr: {
    installBtn: 'Installer sur Mobile',
    iosInstallBtn: 'Installer sur iPhone',
    iosTitle: 'Ajouter à l’écran d’accueil',
    iosSteps: '1. Touchez Partager dans Safari.\n2. Touchez Sur l’écran d’accueil.',
    closeLabel: 'Fermer',
    mobileSectionTitle: 'Application Mobile & Serveur',
    mobileSectionDesc: 'Installez l’application ou configurez l’URL du serveur pour l’APK Android.',
    serverUrlLabel: 'URL du Serveur (Optionnel APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Laissez vide dans le navigateur. Renseignez votre serveur pour l’APK GitHub.',
    serverUrlSave: 'Enregistrer',
    serverUrlSaved: 'Enregistré',
    quickCamera: 'Photo Rapide',
  },
  de: {
    installBtn: 'Mobil-App Installieren',
    iosInstallBtn: 'Auf iPhone Installieren',
    iosTitle: 'Zum Home-Bildschirm',
    iosSteps: '1. Tippen Sie in Safari auf Teilen.\n2. Wählen Sie Zum Home-Bildschirm.',
    closeLabel: 'Schließen',
    mobileSectionTitle: 'Mobile App & Server-URL',
    mobileSectionDesc: 'App auf dem Handy installieren oder Server-URL für den GitHub Android-APK setzen.',
    serverUrlLabel: 'Server-URL (Optional für APK)',
    serverUrlPlaceholder: 'https://your-server-address',
    serverUrlHint: 'Im Browser leer lassen. Für die GitHub-APK hier den eigenen Server eintragen.',
    serverUrlSave: 'Speichern',
    serverUrlSaved: 'Gespeichert',
    quickCamera: 'Schnellfoto',
  },
};
