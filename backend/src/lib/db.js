import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const defaultData = {
  users: [],
  sessions: [],
  messages: [],
  matches: [],
  gifts: [],
  transactions: [],
  reports: [],
  blocks: [],
  paymentOrders: [],
  topupPackages: [],
  vipSubscriptions: [],
  walletLedger: [],
  creatorApplications: [],
  callSessions: [],
  creatorEarnings: [],
  withdrawalRequests: [],
  config: {
    appName: 'Seuxhub',
    version: '1.0.0',
    features: {
      videoChat: true,
      randomMatch: true,
      gifts: true,
      payment: false
    },
    payment: {
      enabled: false,
      provider: 'nagorikpay', // nagorikpay | aamarpay | manual
      mode: 'sandbox', // sandbox | live
      currency: 'BDT',
      note: 'Configure a payment gateway provider from admin panel.',
      nagorikpay: {
        baseUrl: 'https://secure-pay.nagorikpay.com',
        apiKey: ''
      },
      aamarpay: {
        storeId: '',
        signatureKey: '',
        sandboxUrl: 'https://sandbox.aamarpay.com',
        liveUrl: 'https://secure.aamarpay.com'
      },
      manual: {
        instructions: '',
        paymentUrl: ''
      }
    },
    billing: {
      ratePerMinute: 1,
      unit: 'tokens',
      note: 'Amount charged per minute (token minutes)'
    },
    creatorProgram: {
      enabled: true,
      onlyFemaleCreators: true,
      maleCallsFemaleOnly: true,
      creatorSharePercent: 70,
      platformSharePercent: 30,
      requirePhoto: true,
      requireVoice: true,
      note: 'Verified female creators receive calls from male users. Tokens charged per minute.'
    },
    vipPass: {
      enabled: false,
      name: 'VIP Pass',
      price: 0,
      currency: 'BDT',
      durationDays: 30,
      benefits: [
        'Priority matching',
        'VIP badge',
        'Exclusive gifts'
      ]
    }
  }
};

function ensure() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(defaultData, null, 2));
}

function read() {
  ensure();
  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const data = JSON.parse(raw);
  // shallow-merge defaults so new config fields appear without wiping existing DB
  data.config = {
    ...defaultData.config,
    ...(data.config || {}),
    payment: { ...defaultData.config.payment, ...(data.config?.payment || {}) },
    billing: { ...defaultData.config.billing, ...(data.config?.billing || {}), ratePerMinute: (data.config?.billing?.ratePerMinute ?? data.config?.billing?.ratePerSecond ?? defaultData.config.billing.ratePerMinute) },
    vipPass: { ...defaultData.config.vipPass, ...(data.config?.vipPass || {}) },
    creatorProgram: { ...defaultData.config.creatorProgram, ...(data.config?.creatorProgram || {}) },
  };
  if (!Array.isArray(data.paymentOrders)) data.paymentOrders = [];
  if (!Array.isArray(data.topupPackages)) data.topupPackages = [];
  if (!Array.isArray(data.vipSubscriptions)) data.vipSubscriptions = [];
  if (!Array.isArray(data.walletLedger)) data.walletLedger = [];
  if (!Array.isArray(data.creatorApplications)) data.creatorApplications = [];
  if (!Array.isArray(data.callSessions)) data.callSessions = [];
  if (!Array.isArray(data.creatorEarnings)) data.creatorEarnings = [];
  if (!Array.isArray(data.withdrawalRequests)) data.withdrawalRequests = [];
  return data;
}

function write(data) {
  ensure();
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

export function getDb() {
  return read();
}

export function saveDb(data) {
  write(data);
}

export function updateDb(mutator) {
  const data = read();
  const result = mutator(data);
  write(data);
  return result;
}

export function collection(name) {
  return {
    all() {
      return getDb()[name] || [];
    },
    find(predicate) {
      return (getDb()[name] || []).find(predicate);
    },
    filter(predicate) {
      return (getDb()[name] || []).filter(predicate);
    },
    insert(item) {
      return updateDb((db) => {
        if (!db[name]) db[name] = [];
        db[name].push(item);
        return item;
      });
    },
    update(predicate, patch) {
      return updateDb((db) => {
        if (!db[name]) db[name] = [];
        const idx = db[name].findIndex(predicate);
        if (idx === -1) return null;
        db[name][idx] = { ...db[name][idx], ...patch, updatedAt: new Date().toISOString() };
        return db[name][idx];
      });
    },
    remove(predicate) {
      return updateDb((db) => {
        if (!db[name]) db[name] = [];
        const before = db[name].length;
        db[name] = db[name].filter((x) => !predicate(x));
        return before - db[name].length;
      });
    }
  };
}
