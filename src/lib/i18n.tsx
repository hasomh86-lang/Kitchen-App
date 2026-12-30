import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { L10n, Lang } from '@shared/types';
import { pick } from '@shared/types';

/* ---------------------------------------------------------------- */
/*  UI strings. Arabic is colloquial-leaning Gulf "white" Arabic.    */
/* ---------------------------------------------------------------- */
const STRINGS = {
  // shared
  'app.name': { en: 'Artisan Kitchen', ar: 'المطبخ الحرفي' },
  'common.save': { en: 'Save', ar: 'حفظ' },
  'common.saving': { en: 'Saving…', ar: 'جاري الحفظ…' },
  'common.saved': { en: 'Saved', ar: 'تم الحفظ' },
  'common.cancel': { en: 'Cancel', ar: 'إلغاء' },
  'common.delete': { en: 'Delete', ar: 'حذف' },
  'common.edit': { en: 'Edit', ar: 'تعديل' },
  'common.add': { en: 'Add', ar: 'إضافة' },
  'common.close': { en: 'Close', ar: 'إغلاق' },
  'common.back': { en: 'Back', ar: 'رجوع' },
  'common.search': { en: 'Search', ar: 'بحث' },
  'common.loading': { en: 'Loading…', ar: 'لحظة…' },
  'common.error': { en: 'Something went wrong', ar: 'صار خطأ، جرّب مرة ثانية' },
  'common.retry': { en: 'Try again', ar: 'أعد المحاولة' },
  'common.yes': { en: 'Yes', ar: 'نعم' },
  'common.no': { en: 'No', ar: 'لا' },
  'common.confirmDelete': { en: 'Delete this permanently?', ar: 'متأكد تبي تحذفه نهائياً؟' },
  'common.hidden': { en: 'Hidden', ar: 'مخفي' },
  'common.visible': { en: 'Visible', ar: 'ظاهر' },
  'common.featured': { en: 'Featured', ar: 'مميز' },
  'common.name': { en: 'Name', ar: 'الاسم' },
  'common.description': { en: 'Description', ar: 'الوصف' },
  'common.image': { en: 'Image', ar: 'الصورة' },
  'common.upload': { en: 'Upload', ar: 'رفع' },
  'common.remove': { en: 'Remove', ar: 'إزالة' },
  'common.english': { en: 'English', ar: 'إنجليزي' },
  'common.arabic': { en: 'Arabic', ar: 'عربي' },
  'common.offline': { en: 'Offline — showing saved menu', ar: 'بدون إنترنت — نعرض آخر نسخة محفوظة' },
  'common.none': { en: 'None', ar: 'لا يوجد' },
  'common.optional': { en: 'optional', ar: 'اختياري' },
  'common.all': { en: 'All', ar: 'الكل' },

  // public menu
  'menu.eyebrow': { en: 'Private dining curations', ar: 'تجربة طعام خاصة' },
  'menu.choose': { en: 'Choose your menu', ar: 'اختر قائمتك' },
  'menu.explore': { en: 'Explore', ar: 'استعرض' },
  'menu.dishes': { en: 'dishes', ar: 'طبق' },
  'menu.searchPlaceholder': { en: 'Search dishes or ingredients…', ar: 'ابحث عن طبق أو مكوّن…' },
  'menu.noResults': { en: 'Nothing matches that search.', ar: 'ما لقينا شي يطابق بحثك.' },
  'menu.composition': { en: 'Composition', ar: 'القيم الغذائية' },
  'menu.coreComponents': { en: 'Core components', ar: 'المكونات الأساسية' },
  'menu.ingredients': { en: 'Ingredients', ar: 'المكونات' },
  'menu.sides': { en: 'Served with', ar: 'يُقدَّم مع' },
  'menu.recommended': { en: 'Pairs well with', ar: 'يناسبه' },
  'menu.suitableFor': { en: 'Best for', ar: 'مناسب لـ' },
  'menu.kcal': { en: 'kcal', ar: 'سعرة' },
  'menu.cals': { en: 'Cals', ar: 'سعرات' },
  'menu.protein': { en: 'Prot', ar: 'بروتين' },
  'menu.fat': { en: 'Fat', ar: 'دهون' },
  'menu.carbs': { en: 'Carb', ar: 'كارب' },
  'menu.fiber': { en: 'Fiber', ar: 'ألياف' },
  'menu.g': { en: 'g', ar: 'غ' },
  'menu.allDishes': { en: 'All dishes', ar: 'كل الأطباق' },
  'menu.backToMenus': { en: 'All menus', ar: 'كل القوائم' },
  'menu.swipe': { en: 'Swipe to explore', ar: 'اسحب للاستعراض' },
  'menu.updated': { en: 'Menu updated', ar: 'تم تحديث القائمة' },
  'menu.extra': { en: 'Good to know', ar: 'معلومة تهمك' },
  'menu.disclaimerOk': { en: 'I understand', ar: 'تمام، فهمت' },
  'menu.filters': { en: 'Nutrition limits', ar: 'حدود القيم الغذائية' },
  'menu.clearFilters': { en: 'Clear', ar: 'مسح' },
  'menu.view': { en: 'View', ar: 'طريقة العرض' },
  'menu.viewGrid': { en: 'Cards', ar: 'بطاقات' },
  'menu.viewCompact': { en: 'Compact', ar: 'مضغوط' },
  'menu.viewList': { en: 'List', ar: 'قائمة' },
  'menu.theme': { en: 'Visual identity', ar: 'الهوية البصرية' },
  'menu.themeReset': { en: 'Use menu default', ar: 'الافتراضي' },
  'menu.quick': { en: 'Menus', ar: 'القوائم' },
  'menu.under': { en: '<', ar: 'أقل من' },
  'menu.over': { en: '>', ar: 'أكثر من' },
  'menu.portion': { en: 'Portion', ar: 'الحصة' },
  'menu.yourPortion': { en: 'Your portion', ar: 'حصتك' },
  'menu.noneAtPortion': { en: 'Nothing is offered at this portion here.', ar: 'ما فيه أطباق بهذي الحصة هنا.' },
  'menu.showAllPortions': { en: 'Show all portions', ar: 'اعرض كل الحصص' },

  // device gate
  'gate.title': { en: 'Device access', ar: 'الدخول من جهاز مسجّل' },
  'gate.body': { en: 'This menu opens on registered devices only. Enter the access code from your host.', ar: 'هذه القائمة تفتح من الأجهزة المسجّلة فقط. أدخل رمز الدخول اللي عطاك إياه المضيف.' },
  'gate.placeholder': { en: 'Access code', ar: 'رمز الدخول' },
  'gate.unlock': { en: 'Unlock menu', ar: 'افتح القائمة' },
  'gate.wrong': { en: 'That code is not valid for this menu.', ar: 'الرمز غير صحيح لهذه القائمة.' },
  'gate.notFound': { en: 'This menu does not exist or is not active.', ar: 'هذه القائمة غير موجودة أو موقّفة.' },

  // auth
  'auth.staff': { en: 'Staff entrance', ar: 'دخول الموظفين' },
  'auth.signIn': { en: 'Sign in', ar: 'تسجيل الدخول' },
  'auth.signOut': { en: 'Sign out', ar: 'تسجيل الخروج' },
  'auth.email': { en: 'Email', ar: 'البريد الإلكتروني' },
  'auth.password': { en: 'Password', ar: 'كلمة المرور' },
  'auth.setupTitle': { en: 'Create the first administrator', ar: 'إنشاء حساب المدير الأول' },
  'auth.setupBody': { en: 'This only happens once. You will be able to add the rest of the team afterwards.', ar: 'هذي الخطوة مرة وحدة بس. بعدها تقدر تضيف باقي الفريق.' },
  'auth.firstName': { en: 'First name', ar: 'الاسم الأول' },
  'auth.lastName': { en: 'Last name', ar: 'اسم العائلة' },
  'auth.create': { en: 'Create account', ar: 'إنشاء الحساب' },
  'auth.denied': { en: 'Your account has no access yet. Ask an administrator to assign your role.', ar: 'حسابك ما له صلاحية بعد. اطلب من المدير يحدد دورك.' },
  'auth.changePassword': { en: 'Change password', ar: 'تغيير كلمة المرور' },

  // staff nav
  'nav.dashboard': { en: 'Overview', ar: 'نظرة عامة' },
  'nav.dishes': { en: 'Dishes', ar: 'الأطباق' },
  'nav.categories': { en: 'Categories', ar: 'التصنيفات' },
  'nav.orders': { en: 'Orders', ar: 'الطلبات' },
  'nav.butler': { en: 'Butler', ar: 'الباتلر' },
  'nav.chef': { en: 'Kitchen', ar: 'المطبخ' },
  'nav.menus': { en: 'Menus & clients', ar: 'القوائم والعملاء' },
  'nav.users': { en: 'Team', ar: 'الفريق' },
  'nav.devices': { en: 'Devices', ar: 'الأجهزة' },
  'nav.settings': { en: 'Appearance', ar: 'المظهر' },
  'nav.viewMenu': { en: 'Open public menu', ar: 'افتح القائمة العامة' },
  'nav.workingMenu': { en: 'Working menu', ar: 'القائمة الحالية' },

  // roles
  'role.admin': { en: 'Administrator', ar: 'مدير' },
  'role.sub-admin': { en: 'Menu editor', ar: 'محرر قائمة' },
  'role.butler': { en: 'Butler', ar: 'باتلر' },
  'role.chef': { en: 'Chef', ar: 'شيف' },
  'role.pending': { en: 'No access', ar: 'بدون صلاحية' },

  // orders
  'order.new': { en: 'New order', ar: 'طلب جديد' },
  'order.customer': { en: 'Customer', ar: 'العميل' },
  'order.contact': { en: 'Contact', ar: 'التواصل' },
  'order.deliveryAt': { en: 'Delivery time', ar: 'وقت التوصيل' },
  'order.instructions': { en: 'Kitchen instructions', ar: 'تعليمات للمطبخ' },
  'order.internal': { en: 'Internal notes (butler only)', ar: 'ملاحظات داخلية (للباتلر فقط)' },
  'order.items': { en: 'Dishes', ar: 'الأطباق' },
  'order.addDish': { en: 'Add dish', ar: 'أضف طبق' },
  'order.saveDraft': { en: 'Save draft', ar: 'حفظ كمسودة' },
  'order.submit': { en: 'Send to kitchen', ar: 'أرسل للمطبخ' },
  'order.startPreparing': { en: 'Start preparing', ar: 'ابدأ التحضير' },
  'order.markReady': { en: 'Mark ready', ar: 'جاهز' },
  'order.reject': { en: 'Reject', ar: 'رفض' },
  'order.outForDelivery': { en: 'Out for delivery', ar: 'خرج للتوصيل' },
  'order.delivered': { en: 'Delivered', ar: 'تم التوصيل' },
  'order.complete': { en: 'Complete', ar: 'إكمال' },
  'order.cancel': { en: 'Cancel order', ar: 'إلغاء الطلب' },
  'order.active': { en: 'Active', ar: 'نشطة' },
  'order.closed': { en: 'Closed', ar: 'منتهية' },
  'order.empty': { en: 'No orders here yet.', ar: 'ما فيه طلبات هنا بعد.' },
  'order.queueEmpty': { en: 'Kitchen is clear.', ar: 'المطبخ فاضي حالياً.' },
  'order.notes': { en: 'Notes', ar: 'ملاحظات' },
  'order.qty': { en: 'Qty', ar: 'الكمية' },
  'order.history': { en: 'History', ar: 'السجل' },
  'order.live': { en: 'Live', ar: 'مباشر' },
  'order.pickPortion': { en: 'Choose a portion for every dish that has them.', ar: 'اختر الحصة لكل طبق له حصص.' },
  'order.portionGone': { en: 'This portion is no longer on the dish.', ar: 'هذي الحصة ما عادت موجودة بالطبق.' },
  'order.portionGonePick': { en: 'This portion is no longer on the dish. Choose one it has now, or leave it as ordered.', ar: 'هذي الحصة ما عادت موجودة بالطبق. اختر من الحصص الحالية، أو خلّها مثل ما انطلبت.' },

  // portions (staff)
  'portion.title': { en: 'Portions', ar: 'الحصص' },
  'portion.one': { en: 'Portion', ar: 'حصة' },
  'portion.splitHint': { en: 'Served in more than one size or calorie level? Keep it as one dish with several portions instead of copying it.', ar: 'الطبق ينقدّم بأكثر من حجم أو مستوى سعرات؟ خلّه طبق واحد بعدة حصص بدل ما تكرّره.' },
  'portion.split': { en: 'Split into portions', ar: 'قسّمه إلى حصص' },
  'portion.add': { en: 'Add portion', ar: 'أضف حصة' },
  'portion.remove': { en: 'Remove this portion', ar: 'احذف هذي الحصة' },
  'portion.chooseLevel': { en: 'Choose a level…', ar: 'اختر المستوى…' },
  'portion.custom': { en: 'A name just for this dish', ar: 'اسم خاص لهذا الطبق' },
  'portion.newLevel': { en: 'New level…', ar: 'مستوى جديد…' },
  'portion.levels': { en: 'Portion levels', ar: 'مستويات الحصص' },
  'portion.levelsHint': { en: 'Levels are shared by every dish on this menu — 350 kcal, 400 kcal, 500 kcal, or Small, Medium, Large. A guest picks one and the whole menu follows.', ar: 'المستويات مشتركة بين كل أطباق القائمة — مثل 350 سعرة و400 سعرة و500 سعرة، أو صغير ووسط وكبير. الضيف يختار مستواه والقائمة كلها تمشي عليه.' },
  'portion.levelsEmpty': { en: 'No levels yet. Add the first one below.', ar: 'ما فيه مستويات بعد. أضف أول مستوى من تحت.' },
  'portion.levelName': { en: 'Level name', ar: 'اسم المستوى' },
  'portion.unused': { en: 'Not used', ar: 'مو مستخدم' },
  'portion.deleteLevel': { en: 'Delete this level?', ar: 'تحذف هذا المستوى؟' },
  'portion.deleteLevelBody': { en: 'Dishes keep the portion under the same name. It just stops being a level guests can pick for the whole menu.', ar: 'الأطباق تحتفظ بالحصة بنفس الاسم، بس ما عاد يكون مستوى يختاره الضيف للقائمة كلها.' },
  'portion.needsName': { en: 'Every portion needs a level or a name.', ar: 'كل حصة لازم لها مستوى أو اسم.' },
  'portion.amountHint': { en: 'Leave a quantity empty to list the item without one. Enter 0 if it is not in that portion.', ar: 'اترك الكمية فاضية لو تبي الصنف يظهر بدون كمية، واكتب 0 لو مو موجود في هذي الحصة.' },
  'portion.unit': { en: 'Unit', ar: 'الوحدة' },
  'portion.moveUp': { en: 'Move up', ar: 'ارفعه' },
  'portion.moveDown': { en: 'Move down', ar: 'نزّله' },
} satisfies Record<string, L10n>;

export type StringKey = keyof typeof STRINGS;

interface I18n {
  lang: Lang;
  dir: 'rtl' | 'ltr';
  setLang: (l: Lang) => void;
  toggle: () => void;
  t: (k: StringKey) => string;
  l: (v: L10n | null | undefined) => string;
  other: Lang;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children, initial, storageKey = 'ak.lang' }: { children: ReactNode; initial?: Lang; storageKey?: string }) {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem(storageKey) as Lang | null;
      if (saved === 'ar' || saved === 'en') return saved;
    } catch {}
    return initial ?? 'ar';
  });
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { localStorage.setItem(storageKey, l); } catch {}
  }, [storageKey]);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);
  const value = useMemo<I18n>(() => ({
    lang,
    dir: lang === 'ar' ? 'rtl' : 'ltr',
    other: lang === 'ar' ? 'en' : 'ar',
    setLang,
    toggle: () => setLang(lang === 'ar' ? 'en' : 'ar'),
    t: (k) => STRINGS[k]?.[lang] ?? k,
    l: (v) => pick(v, lang),
  }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside provider');
  return v;
}

/** Format "Name: 120g" ingredient strings coming from the old system. */
export function splitAmount(s: string): { name: string; amount: string } {
  const m = /^(.*?):\s*([\d.,]+\s*(?:g|gm|gr|ml|kg|غ|جم|مل)?)\s*$/i.exec(s);
  return m ? { name: m[1].trim(), amount: m[2].trim() } : { name: s, amount: '' };
}

/** "3 portions" — Arabic counts need their own forms. */
export function countPortions(n: number, lang: Lang): string {
  if (lang === 'en') return n === 1 ? '1 portion' : `${n} portions`;
  if (n === 1) return 'حصة وحدة';
  if (n === 2) return 'حصتين';
  return n <= 10 ? `${n} حصص` : `${n} حصة`;
}

/** "4 dishes". */
export function countDishes(n: number, lang: Lang): string {
  if (lang === 'en') return n === 1 ? '1 dish' : `${n} dishes`;
  if (n === 1) return 'طبق واحد';
  if (n === 2) return 'طبقين';
  return n >= 3 && n <= 10 ? `${n} أطباق` : `${n} طبق`;
}

/** The dishes of a category that the chosen portion leaves out: "2 more dishes come in other portions". */
export function dishesAtOtherPortions(n: number, lang: Lang): string {
  if (lang === 'en') return n === 1 ? '1 more dish comes in other portions' : `${n} more dishes come in other portions`;
  if (n === 1) return 'فيه طبق ثاني بحصص غير هذي';
  if (n === 2) return 'فيه طبقين ثانيين بحصص غير هذي';
  return n <= 10 ? `فيه ${n} أطباق ثانية بحصص غير هذي` : `فيه ${n} طبق ثاني بحصص غير هذي`;
}

export const fmtDate = (iso: string | null | undefined, lang: Lang, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }) =>
  iso ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', opts).format(new Date(iso)) : '';
