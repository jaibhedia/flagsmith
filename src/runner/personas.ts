/** Seeded persona generator: the same seed always produces the same people. */

export const CRYPTO_LEVELS = ['never used', 'heard of it', 'owns a wallet', 'active trader'] as const;
export type Crypto = (typeof CRYPTO_LEVELS)[number];
export type Device = 'Android' | 'iOS' | 'Desktop';

export interface Persona {
  id: string;
  name: string;
  age: number;
  city: string;
  country: string;
  device: Device;
  gamerType: string;
  crypto: Crypto;
  context: string;
  traits: string[];
}

type Weighted<T> = readonly (readonly [T, number])[];

const COUNTRIES: Weighted<string> = [
  ['India', 25],
  ['Brazil', 10],
  ['USA', 10],
  ['Indonesia', 8],
  ['Philippines', 8],
  ['Nigeria', 7],
  ['Vietnam', 6],
  ['Turkey', 5],
  ['Mexico', 5],
  ['Germany', 4],
  ['UK', 4],
  ['Pakistan', 4],
  ['Egypt', 4],
];

const PLACES: Record<string, { names: string[]; cities: string[] }> = {
  India: {
    names: ['Priya', 'Rahul', 'Ananya', 'Arjun', 'Sneha', 'Vikram', 'Neha', 'Karthik', 'Pooja', 'Rohan', 'Divya', 'Aditya'],
    cities: ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune', 'Kolkata', 'Jaipur'],
  },
  Brazil: {
    names: ['Ana', 'João', 'Maria', 'Pedro', 'Juliana', 'Lucas', 'Camila', 'Gabriel'],
    cities: ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Recife', 'Curitiba'],
  },
  USA: {
    names: ['Emily', 'Michael', 'Jessica', 'Chris', 'Ashley', 'Tyler', 'Megan', 'Brandon'],
    cities: ['Austin', 'Chicago', 'Los Angeles', 'Atlanta', 'Phoenix', 'Seattle'],
  },
  Indonesia: {
    names: ['Siti', 'Budi', 'Dewi', 'Agus', 'Putri', 'Rizky', 'Ayu', 'Dimas'],
    cities: ['Jakarta', 'Surabaya', 'Bandung', 'Medan', 'Yogyakarta'],
  },
  Philippines: {
    names: ['Maria', 'Jose', 'Angel', 'Mark', 'Kristine', 'John Paul', 'Jasmine', 'Carlo'],
    cities: ['Manila', 'Quezon City', 'Cebu City', 'Davao City'],
  },
  Nigeria: {
    names: ['Chioma', 'Emeka', 'Aisha', 'Tunde', 'Ngozi', 'Ibrahim', 'Funke', 'Segun'],
    cities: ['Lagos', 'Abuja', 'Ibadan', 'Port Harcourt', 'Kano'],
  },
  Vietnam: {
    names: ['Linh', 'Minh', 'Huong', 'Tuan', 'Trang', 'Duc', 'Mai', 'Nam'],
    cities: ['Ho Chi Minh City', 'Hanoi', 'Da Nang', 'Can Tho'],
  },
  Turkey: {
    names: ['Elif', 'Mehmet', 'Zeynep', 'Mustafa', 'Merve', 'Emre', 'Ayşe', 'Burak'],
    cities: ['Istanbul', 'Ankara', 'Izmir', 'Bursa'],
  },
  Mexico: {
    names: ['Guadalupe', 'José', 'Fernanda', 'Luis', 'Daniela', 'Carlos', 'Alejandra', 'Miguel'],
    cities: ['Mexico City', 'Guadalajara', 'Monterrey', 'Puebla'],
  },
  Germany: {
    names: ['Anna', 'Lukas', 'Laura', 'Felix', 'Lena', 'Jonas', 'Julia', 'Tim'],
    cities: ['Berlin', 'Hamburg', 'Munich', 'Cologne'],
  },
  UK: {
    names: ['Olivia', 'Jack', 'Sophie', 'Harry', 'Chloe', 'Callum', 'Amy', 'Daniel'],
    cities: ['London', 'Manchester', 'Birmingham', 'Glasgow'],
  },
  Pakistan: {
    names: ['Ayesha', 'Ali', 'Fatima', 'Hamza', 'Hira', 'Usman', 'Sana', 'Bilal'],
    cities: ['Karachi', 'Lahore', 'Islamabad', 'Faisalabad'],
  },
  Egypt: {
    names: ['Nour', 'Ahmed', 'Mariam', 'Mahmoud', 'Salma', 'Omar', 'Yasmin', 'Karim'],
    cities: ['Cairo', 'Alexandria', 'Giza', 'Mansoura'],
  },
};

const DEVICES: Weighted<Device> = [
  ['Android', 60],
  ['iOS', 20],
  ['Desktop', 20],
];

const GAMER_TYPES: Weighted<string> = [
  ['casual mobile', 40],
  ['competitive/esports', 20],
  ['web3 gamer', 15],
  ['lapsed gamer', 15],
  ['student killing time', 10],
];

const CRYPTO: Weighted<Crypto> = [
  ['never used', 50],
  ['heard of it', 25],
  ['owns a wallet', 20],
  ['active trader', 5],
];

// Web3 gamers always hold a wallet or trade, in the same 20:5 proportion as everyone else.
const CRYPTO_WEB3: Weighted<Crypto> = [
  ['owns a wallet', 20],
  ['active trader', 5],
];

const CONTEXTS = ['commuting', 'short break at work/class', 'evening free time', 'bored in a queue'];
// Nobody opens a desktop browser on a bus or in a queue.
const DESKTOP_CONTEXTS = ['short break at work/class', 'evening free time'];

const TRAITS = [
  'impatient',
  'skeptical of "win money" ads',
  'competitive',
  'frugal',
  'privacy-conscious',
  'loves leaderboards',
];

/** mulberry32: small, fast, and good enough to draw personas. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makePersonas(n: number, seed: number, runId: string): Persona[] {
  const next = rng(seed);
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const weighted = <T>(list: Weighted<T>): T => {
    let roll = next() * list.reduce((sum, [, w]) => sum + w, 0);
    for (const [value, w] of list) {
      roll -= w;
      if (roll < 0) return value;
    }
    return list[list.length - 1]![0];
  };

  return Array.from({ length: n }, (_, i) => {
    const country = weighted(COUNTRIES);
    const place = PLACES[country]!;
    const device = weighted(DEVICES);
    const gamerType = weighted(GAMER_TYPES);
    const age = gamerType === 'student killing time' ? int(18, 26) : int(18, 45);
    const first = pick(TRAITS);
    const traits = next() < 0.5 ? [first] : [first, pick(TRAITS.filter((t) => t !== first))];
    return {
      id: `ghost_${runId}_${i}`,
      name: pick(place.names),
      age,
      city: pick(place.cities),
      country,
      device,
      gamerType,
      crypto: weighted(gamerType === 'web3 gamer' ? CRYPTO_WEB3 : CRYPTO),
      context: pick(device === 'Desktop' ? DESKTOP_CONTEXTS : CONTEXTS),
      traits,
    };
  });
}

const CRYPTO_PHRASE: Record<Crypto, string> = {
  'never used': 'never used crypto',
  'heard of it': 'heard of crypto',
  'owns a wallet': 'owns a crypto wallet',
  'active trader': 'active crypto trader',
};

export const cryptoPhrase = (c: Crypto): string => CRYPTO_PHRASE[c];

/** What the model is told about the person. The id is left out on purpose: it would give the game away. */
export function personaCard(p: Persona): string {
  return [
    `Name: ${p.name}`,
    `Age: ${p.age}`,
    `Location: ${p.city}, ${p.country}`,
    `Device: ${p.device}`,
    `Gamer type: ${p.gamerType}`,
    `Crypto experience: ${cryptoPhrase(p.crypto)}`,
    `Situation right now: ${p.context}`,
    `Personality: ${p.traits.join(', ')}`,
  ].join('\n');
}

/** `Priya, 24, Bengaluru · Android · never used crypto` */
export const logLabel = (p: Persona): string =>
  `${p.name}, ${p.age}, ${p.city} · ${p.device} · ${cryptoPhrase(p.crypto)}`;
