/* /epe sayfasının saf mantığı: not listesini ayrıştırma ve İYS II hesabı.
   DOM'a, storage'a, tarayıcıya bağımlı bir şey yok. */

export interface GradeRow {
  code: string;
  value: number;
  /** Henüz alınmamış, varsayılan not: hesaba girer, sıralamaya girmez. */
  tahmin?: boolean;
}

export type Group = '501' | '401';
export type ComponentKey = 'QZ' | 'WA' | 'SA';
export type Status = 'missing' | 'free' | 'target' | 'impossible' | 'settled';

export const THRESHOLD: Record<Group, number> = { '501': 74.5, '401': 79.5 };

export const COMPONENTS: Record<ComponentKey, { label: string; weight: number }> = {
  QZ: { label: 'Küçük sınavlar (quiz)', weight: 0.25 },
  WA: { label: 'Yazma değerlendirmesi', weight: 0.15 },
  SA: { label: 'Konuşma değerlendirmesi', weight: 0.1 },
};

/** DBE 501 güz dönemi planı: toplam kaç quiz, writing, speaking ve ara sınav var. Kalanlar buna göre bulunur. */
export const DONEM: Record<ComponentKey, number> = { QZ: 10, WA: 2, SA: 2 };
export const DONEM_ARA_SINAV = 2;

export const fmt = (n: number) => n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* OCR tolere eden ön düzeltmeler: O/I rakam komşuluysa 0/1'dir;
   VVA/W A → WA, Q2/0Z → QZ, 5A → SA. */
export function normalizeOcrText(text: string): string {
  return text
    .toUpperCase()
    .replace(/\|/g, '1')
    .replace(/O(?=[0-9])/g, '0')
    .replace(/(?<=[0-9])O/g, '0')
    .replace(/I(?=[0-9])/g, '1')
    .replace(/(?<=[0-9])I/g, '1')
    .replace(/VVA/g, 'WA')
    .replace(/W\s+A(?=[0-9])/g, 'WA')
    .replace(/Q2(?=[0-9])/g, 'QZ')
    .replace(/0Z(?=[0-9])/g, 'QZ')
    .replace(/(^|[^A-Z0-9])5A(?=[0-9])/g, '$1SA');
}

const CODE_RE = /(AT|QZ|WA|SA|MT|MD)$/;
const isNum = (t: string | undefined) => t != null && /^\d/.test(t);
const toVal = (t: string) => Number.parseFloat(t.replace(',', '.'));

/* "AT01 12 QZ00 84,5 …" biçimindeki metni satırlara çevirir.
   Kodlar hep harf + 2 hanedir (QZ00, WA01). Metin harf ve sayı parçalarına bölünür;
   OCR'ın araya soktuğu fazladan rakam ("WA001 60", "WAO01 60") ya da yapıştırdığı not
   ("QZ0084", "SA01100") bu kurala göre ayrılır.
   Aynı kod iki kez gelirse sonuncusu kalır; 0–100 dışı notlar atılır. */
export function parseGrades(text: string): GradeRow[] {
  const rows = new Map<string, number>();
  const tokens = normalizeOcrText(text).match(/[A-Z]+|\d+(?:[.,]\d+)?/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const kind = CODE_RE.exec(tokens[i])?.[1];
    const digits = tokens[i + 1];
    if (!kind || !isNum(digits) || /[.,]/.test(digits)) continue;
    const next = tokens[i + 2];
    // Ara sınav bölümleri: "MT1A 55", "MT1B 14" (A = dinleme/dil/kelime/okuma, B = writing).
    if ((kind === 'MT' || kind === 'MD') && digits.length <= 2 && /^[AB]$/.test(next ?? '') && isNum(tokens[i + 3])) {
      const v = toVal(tokens[i + 3]);
      if (Number.isFinite(v) && v >= 0 && v <= 100) rows.set(`MT${Number(digits)}${next}`, v);
      i += 3;
      continue;
    }
    let num: string;
    let value: number;
    if (isNum(next) && digits.length <= 3) {
      // "WA01 60" ya da fazladan rakamlı "WA001 60": son iki hane kod numarası.
      num = digits.slice(-2);
      value = toVal(next);
      i += 2;
    } else if (digits.length >= 3) {
      // Not koda yapışmış: "QZ0084", "SA01100". 100'ü aşıyorsa OCR başa fazladan
      // rakam sokmuştur ("ATO0112" = AT01 12): ilk haneyi at.
      num = digits.slice(0, 2);
      value = toVal(digits.slice(2));
      if (value > 100 && digits.length >= 5) {
        num = digits.slice(1, 3);
        value = toVal(digits.slice(3));
      }
      i += 1;
    } else {
      continue;
    }
    if (!Number.isFinite(value) || value < 0 || value > 100) continue;
    rows.set(kind + num.padStart(2, '0'), value);
  }
  return [...rows].map(([code, value]) => ({ code, value }));
}

export interface Average {
  /** Dönem sonu için kullanılan ortalama (kalanlar için beklenen not girildiyse onu da içerir). */
  avg: number;
  /** Girilmiş not sayısı. */
  count: number;
  /** Hiç not yok, tamamen tahmin. */
  estimated: boolean;
  contribution: number;
  /** Dönem sonuna kadar kalan not sayısı (DONEM - girilen). */
  remaining: number;
  /** Kalanlar için beklenen not hesaba katıldı mı. */
  expectedUsed: boolean;
  /** Yalnızca girilmiş notların ortalaması. */
  currentAvg: number | null;
}

export interface ComputeOutput {
  group: Group;
  threshold: number;
  quiz: Average | null;
  writing: Average | null;
  speaking: Average | null;
  missing: ComponentKey[];
  /** Quiz + yazma + konuşma katkısı (üçü de belli değilse null). */
  r: number | null;
  /** Gereken ara sınav ortalaması (M). */
  m: number | null;
  midtermCount: number;
  midtermTaken: number;
  midtermTotal: number;
  midtermAvg: number | null;
  /** Bölümlerinden biri eksik olduğu için hesaba katılmayan ara sınavların eksik kodları. */
  midtermMissingParts: string[];
  remainingCount: number;
  /** kalan sınavlarda gereken ortalama (0 < k < n iken). */
  remainingNeeded: number | null;
  status: Status;
  /** Ara sınavlardan 100 alınırsa ulaşılacak güz ortalaması (M > 100 durumunda). */
  averageIf100: number | null;
  /** Tüm ara sınavlar bitmişse şu anki güz ortalaması ve sonucu. */
  settledFall: number | null;
  settledPass: boolean | null;
}

export interface Midterm {
  no: number;
  /** 100 üzerinden ara sınav notu (A + B toplamı ya da tek satırlık eski MT01 notu). */
  value: number;
  /** A ve B'den biri henüz yoksa false; o ara sınav hesaba katılmaz. */
  complete: boolean;
  /** Eksik bölümün kodu (ör. "MT1B"). */
  missingPart: string | null;
}

/* Ara sınavlar: MT1A + MT1B = 1. ara sınav (100 üzerinden). Bölümsüz eski kodlar (MT01) tek başına
   bir ara sınavdır. Bölümlerinden biri eksik olan ara sınav "tamamlanmamış" sayılır. */
export function midterms(rows: GradeRow[]): Midterm[] {
  const byNo = new Map<number, { A?: number; B?: number; whole?: number }>();
  for (const r of rows) {
    const m = /^(?:MT|MD)(\d{1,2})([AB])?$/.exec(r.code);
    if (!m || !Number.isFinite(r.value)) continue;
    const no = Number(m[1]);
    const g = byNo.get(no) ?? {};
    if (m[2] === 'A') g.A = r.value;
    else if (m[2] === 'B') g.B = r.value;
    else g.whole = r.value;
    byNo.set(no, g);
  }
  return [...byNo.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([no, g]) => {
      if (g.A == null && g.B == null) return { no, value: g.whole!, complete: true, missingPart: null };
      const complete = g.A != null && g.B != null;
      return {
        no,
        value: Math.min(100, (g.A ?? 0) + (g.B ?? 0)),
        complete,
        missingPart: complete ? null : `MT${no}${g.A == null ? 'A' : 'B'}`,
      };
    });
}

const midOf = (rows: GradeRow[]) => midterms(rows).filter((m) => m.complete).map((m) => m.value);

export function compute(
  rows: GradeRow[],
  group: Group,
  midtermCount: number,
  estimates: { QZ?: number | null; WA?: number | null; SA?: number | null } = {},
): ComputeOutput {
  const threshold = THRESHOLD[group];
  const avgOf = (vals: number[]) => vals.reduce((a, b) => a + b, 0) / vals.length;
  // Kalan notlar için beklenen ortalama (est) girildiyse dönem sonu ortalaması girilenlerle birlikte hesaplanır;
  // girilmediyse şu anki ortalama sayılır (kalanlardan da aynısı alınmış gibi).
  const mk = (vals: number[], est: number | null | undefined, weight: number, key: ComponentKey): Average | null => {
    const remaining = Math.max(0, DONEM[key] - vals.length);
    const hasEst = est != null && Number.isFinite(est);
    if (vals.length) {
      const currentAvg = avgOf(vals);
      const expectedUsed = hasEst && remaining > 0;
      const avg = expectedUsed ? (vals.reduce((a, b) => a + b, 0) + est! * remaining) / (vals.length + remaining) : currentAvg;
      return { avg, count: vals.length, estimated: false, contribution: weight * avg, remaining, expectedUsed, currentAvg };
    }
    if (hasEst) {
      return { avg: est!, count: 0, estimated: true, contribution: weight * est!, remaining, expectedUsed: true, currentAvg: null };
    }
    return null;
  };

  const quiz = mk(
    rows.filter((r) => r.code.startsWith('QZ')).map((r) => r.value),
    estimates.QZ,
    COMPONENTS.QZ.weight,
    'QZ',
  );
  const writing = mk(
    rows.filter((r) => r.code.startsWith('WA')).map((r) => r.value),
    estimates.WA,
    COMPONENTS.WA.weight,
    'WA',
  );
  const speaking = mk(
    rows.filter((r) => r.code.startsWith('SA')).map((r) => r.value),
    estimates.SA,
    COMPONENTS.SA.weight,
    'SA',
  );

  const missing: ComponentKey[] = [];
  if (!quiz) missing.push('QZ');
  if (!writing) missing.push('WA');
  if (!speaking) missing.push('SA');

  const mids = midOf(rows);
  const midtermTaken = mids.length;
  const midtermTotal = mids.reduce((a, b) => a + b, 0);
  const midtermAvg = midtermTaken ? midtermTotal / midtermTaken : null;

  const out: ComputeOutput = {
    group,
    threshold,
    quiz,
    writing,
    speaking,
    missing,
    r: null,
    m: null,
    midtermCount,
    midtermTaken,
    midtermTotal,
    midtermAvg,
    midtermMissingParts: midterms(rows).filter((m) => !m.complete).map((m) => m.missingPart!),
    remainingCount: Math.max(0, midtermCount - midtermTaken),
    remainingNeeded: null,
    status: 'missing',
    averageIf100: null,
    settledFall: null,
    settledPass: null,
  };

  if (missing.length) return out;

  const r = quiz.contribution + writing.contribution + speaking.contribution;
  const m = (threshold - r) / 0.5;
  out.r = r;
  out.m = m;
  out.averageIf100 = r + 50;

  if (midtermTaken > 0 && midtermTaken >= midtermCount) {
    const fall = r + 0.5 * (midtermTotal / midtermTaken);
    out.status = 'settled';
    out.settledFall = fall;
    out.settledPass = fall >= threshold;
    return out;
  }

  // Bir kısmı alındıysa karar kalan sınavlarda gereken ortalamaya göre verilir.
  let need = m;
  if (midtermTaken > 0) {
    const left = midtermCount - midtermTaken;
    need = (midtermCount * m - midtermTotal) / left;
    out.remainingNeeded = need;
    out.averageIf100 = r + 0.5 * ((midtermTotal + 100 * left) / midtermCount);
  }

  if (need <= 0) out.status = 'free';
  else if (need > 100) out.status = 'impossible';
  else out.status = 'target';

  return out;
}

export interface Scenario {
  midterm: number;
  fall: number;
  pass: boolean;
}

/* Ara sınav ortalaması 50/60/…/100 olursa güz ortalaması ne olur?
   Bazı ara sınavlar alındıysa (taken), değerler KALAN ara sınavların ortalamasıdır;
   alınanlar gerçek notlarıyla hesaba girer. */
export function scenarios(
  r: number,
  group: Group,
  taken?: { count: number; taken: number; total: number },
): Scenario[] {
  const left = taken ? taken.count - taken.taken : 0;
  return [50, 60, 70, 80, 90, 100].map((midterm) => {
    const avg = taken && taken.taken > 0 && left > 0 ? (taken.total + midterm * left) / taken.count : midterm;
    const fall = r + 0.5 * avg;
    return { midterm, fall, pass: fall >= THRESHOLD[group] };
  });
}

/* Sıralama ortalaması: yalnızca gerçek notlar (tahmin yok). Olan bileşenlerin ağırlıklı ortalaması,
   100 üzerinden: ara sınav %50, quiz %25, writing %15, speaking %10; eksik bileşenin ağırlığı paydadan düşer.
   Böylece ara sınava girmiş ve girmemiş öğrenciler aynı ölçekte kıyaslanır. */
export function rankAverage(rows: GradeRow[]): number | null {
  let sum = 0;
  let w = 0;
  const mids = midterms(rows.filter((r) => !r.tahmin)).filter((m) => m.complete);
  if (mids.length) {
    sum += 0.5 * (mids.reduce((a, m) => a + m.value, 0) / mids.length);
    w += 0.5;
  }
  const parts: [RegExp, number][] = [
    [/^QZ/, 0.25],
    [/^WA/, 0.15],
    [/^SA/, 0.1],
  ];
  for (const [re, weight] of parts) {
    const vals = rows.filter((r) => !r.tahmin && re.test(r.code) && Number.isFinite(r.value)).map((r) => r.value);
    if (!vals.length) continue;
    sum += weight * (vals.reduce((a, b) => a + b, 0) / vals.length);
    w += weight;
  }
  return w ? sum / w : null;
}
