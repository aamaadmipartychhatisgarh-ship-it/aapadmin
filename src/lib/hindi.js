// ENGLISH → HINDI for Announcement Letter tables (pasted from Announcement Pending). Runs offline, no external service:
//   1. Column headings and party posts / location words are TRANSLATED from a fixed glossary (Lok Sabha → लोकसभा,
//      District President → जिला अध्यक्ष, Wing → प्रकोष्ठ …). Location names with a Hindi name in Master Data use it
//      (the server passes those in as `extra`).
//   2. Common names / surnames come from a glossary (Yadav → यादव, Sharma → शर्मा …).
//   3. Anything else is TRANSLITERATED phonetically (Roman Hindi → Devanagari), e.g. "Nishu" → "निशु".
// The result is a starting point the user edits in the letter before marking it Final; text already in Devanagari, numbers
// and punctuation are kept as they are.

const DEVANAGARI = /[ऀ-ॿ]/;

// Column headings (Announcement Pending / letter tables).
export const HEADINGS = {
  "name": "नाम", "designation": "पद", "post": "पद", "lok sabha": "लोकसभा", "loksabha": "लोकसभा", "district": "जिला",
  "vidhan sabha": "विधानसभा", "vidhansabha": "विधानसभा", "assembly": "विधानसभा", "block": "ब्लॉक", "zone": "ज़ोन",
  "mobile": "मोबाइल", "phone": "मोबाइल", "s.no": "क्र.", "sr. no.": "क्र.", "sr no": "क्र.", "s no": "क्र.", "serial": "क्र.",
  "ward": "वार्ड", "village": "गाँव", "address": "पता", "remarks": "टिप्पणी", "status": "स्थिति", "wing": "प्रकोष्ठ",
};

// Multi-word phrases first (longest match wins), then single words. Lower-case keys.
const PHRASES = {
  "lok sabha": "लोकसभा", "vidhan sabha": "विधानसभा", "vice president": "उपाध्यक्ष", "general secretary": "महासचिव",
  "joint secretary": "संयुक्त सचिव", "social media": "सोशल मीडिया", "working president": "कार्यकारी अध्यक्ष",
  "sangathan mantri": "संगठन मंत्री", "organisation secretary": "संगठन सचिव", "organization secretary": "संगठन सचिव",
  "ex employee": "पूर्व कर्मचारी", "ex-employee": "पूर्व कर्मचारी", "seh prabhari": "सह प्रभारी", "sah prabhari": "सह प्रभारी",
  "co incharge": "सह प्रभारी", "co-incharge": "सह प्रभारी", "media incharge": "मीडिया प्रभारी", "state seh prabhari": "प्रदेश सह प्रभारी",
  "polling booth": "पोलिंग बूथ", "booth president": "बूथ अध्यक्ष", "karyakari adhyaksh": "कार्यकारी अध्यक्ष",
  "no zone": "कोई ज़ोन नहीं",
};
const WORDS = {
  // posts
  "president": "अध्यक्ष", "adhyaksh": "अध्यक्ष", "adhyaksha": "अध्यक्ष", "secretary": "सचिव", "sachiv": "सचिव",
  "prabhari": "प्रभारी", "incharge": "प्रभारी", "in-charge": "प्रभारी", "coordinator": "समन्वयक", "sanyojak": "संयोजक",
  "convenor": "संयोजक", "convener": "संयोजक", "treasurer": "कोषाध्यक्ष", "spokesperson": "प्रवक्ता", "pravakta": "प्रवक्ता",
  "member": "सदस्य", "observer": "पर्यवेक्षक", "volunteer": "स्वयंसेवक", "mantri": "मंत्री", "minister": "मंत्री",
  "seh": "सह", "sah": "सह", "co": "सह", "deputy": "उप", "vice": "उप", "joint": "संयुक्त", "general": "महा", "chief": "मुख्य",
  "candidate": "प्रत्याशी", "worker": "कार्यकर्ता", "karyakarta": "कार्यकर्ता", "leader": "नेता", "mla": "विधायक",
  // levels / places
  "state": "प्रदेश", "pradesh": "प्रदेश", "zone": "ज़ोन", "zonal": "ज़ोनल", "district": "जिला", "zila": "जिला", "jila": "जिला",
  "assembly": "विधानसभा", "vidhansabha": "विधानसभा", "loksabha": "लोकसभा", "block": "ब्लॉक", "ward": "वार्ड", "booth": "बूथ",
  "city": "शहर", "nagar": "नगर", "gram": "ग्राम", "village": "गाँव", "panchayat": "पंचायत", "janpad": "जनपद", "tehsil": "तहसील",
  "mandal": "मंडल", "sector": "सेक्टर", "division": "संभाग", "rural": "ग्रामीण", "urban": "शहरी", "north": "उत्तर",
  "south": "दक्षिण", "east": "पूर्व", "west": "पश्चिम", "nigam": "निगम", "palika": "पालिका",
  // wings
  "wing": "प्रकोष्ठ", "cell": "प्रकोष्ठ", "prakoshth": "प्रकोष्ठ", "mahila": "महिला", "women": "महिला", "youth": "युवा",
  "yuva": "युवा", "minority": "अल्पसंख्यक", "labour": "श्रमिक", "labor": "श्रमिक", "trade": "व्यापार", "transport": "परिवहन",
  "legal": "विधि", "media": "मीडिया", "social": "सोशल", "kisan": "किसान", "farmer": "किसान", "student": "छात्र",
  "doctor": "डॉक्टर", "teacher": "शिक्षक", "employee": "कर्मचारी", "sports": "खेल", "culture": "संस्कृति", "cultural": "सांस्कृतिक",
  "main": "मुख्य", "and": "एवं", "of": "", "the": "",
  // Chhattisgarh districts / Lok Sabhas / common places
  "raipur": "रायपुर", "bilaspur": "बिलासपुर", "durg": "दुर्ग", "bastar": "बस्तर", "surguja": "सरगुजा", "sarguja": "सरगुजा",
  "raigarh": "रायगढ़", "korba": "कोरबा", "jashpur": "जशपुर", "janjgir": "जांजगीर", "champa": "चांपा", "mahasamund": "महासमुंद",
  "rajnandgaon": "राजनांदगांव", "kanker": "कांकेर", "korea": "कोरिया", "koriya": "कोरिया", "balod": "बालोद", "bemetara": "बेमेतरा",
  "dhamtari": "धमतरी", "gariyaband": "गरियाबंद", "kabeerdham": "कबीरधाम", "kawardha": "कवर्धा", "mungeli": "मुंगेली",
  "bijapur": "बीजापुर", "sukma": "सुकमा", "konta": "कोंटा", "narayanpur": "नारायणपुर", "kondagaon": "कोंडागांव", "dantewada": "दंतेवाड़ा",
  "balodabazar": "बलौदाबाजार", "bhatapara": "भाटापारा", "balrampur": "बलरामपुर", "ramanujganj": "रामानुजगंज", "surajpur": "सूरजपुर",
  "sakti": "सक्ती", "sarangarh": "सारंगढ़", "bilaigarh": "बिलाईगढ़", "gaurela": "गौरेला", "pendra": "पेंड्रा", "marwahi": "मरवाही",
  "khairagarh": "खैरागढ़", "manendragarh": "मनेंद्रगढ़", "chirmiri": "चिरमिरी", "bharatpur": "भरतपुर", "mohla": "मोहला",
  "manpur": "मानपुर", "ambagarh": "अंबागढ़", "chouki": "चौकी", "kunkuri": "कुनकुरी", "pathalgaon": "पत्थलगांव", "ambikapur": "अंबिकापुर",
  "bhilai": "भिलाई", "jagdalpur": "जगदलपुर", "gunderdehi": "गुंडरदेही", "kharsia": "खरसिया", "dharamjaigarh": "धरमजयगढ़",
  "lailunga": "लैलूंगा", "chhattisgarh": "छत्तीसगढ़", "uttar": "उत्तर", "dakshin": "दक्षिण", "purv": "पूर्व", "paschim": "पश्चिम",
  // common names
  "yadav": "यादव", "sharma": "शर्मा", "verma": "वर्मा", "singh": "सिंह", "kumar": "कुमार", "kumari": "कुमारी", "patel": "पटेल",
  "sahu": "साहू", "thakur": "ठाकुर", "gupta": "गुप्ता", "agrawal": "अग्रवाल", "agarwal": "अग्रवाल", "tiwari": "तिवारी",
  "mishra": "मिश्रा", "pandey": "पांडेय", "dubey": "दुबे", "chandrakar": "चंद्राकर", "netam": "नेताम", "dhruw": "ध्रुव", "dhruv": "ध्रुव",
  "kashyap": "कश्यप", "markam": "मरकाम", "mandavi": "मंडावी", "rao": "राव", "khan": "खान", "ali": "अली", "devi": "देवी",
  "bai": "बाई", "lal": "लाल", "prasad": "प्रसाद", "ram": "राम", "chand": "चंद", "nishad": "निषाद", "kurre": "कुर्रे",
  "tandon": "टंडन", "jangde": "जांगड़े", "banjare": "बंजारे", "ratre": "रात्रे", "sonwani": "सोनवानी", "dewangan": "देवांगन",
  "sinha": "सिन्हा", "shrivastava": "श्रीवास्तव", "srivastava": "श्रीवास्तव", "jain": "जैन", "soni": "सोनी", "rathore": "राठौर",
  "chandra": "चंद्र", "bhagat": "भगत", "minj": "मिंज", "ekka": "एक्का", "tirkey": "तिर्की", "lakra": "लकड़ा", "kujur": "कुजूर",
  "baghel": "बघेल", "kanwar": "कंवर", "painkra": "पैंकरा", "rajwade": "रजवाड़े", "sahu ji": "साहू जी", "mahant": "महंत",
  "patil": "पाटिल", "das": "दास", "khanna": "खन्ना", "rai": "राय", "roy": "रॉय", "chouhan": "चौहान", "chauhan": "चौहान",
  "kaushik": "कौशिक", "dwivedi": "द्विवेदी", "trivedi": "त्रिवेदी", "chaturvedi": "चतुर्वेदी", "shukla": "शुक्ला", "tripathi": "त्रिपाठी",
  "jaiswal": "जायसवाल", "gond": "गोंड", "uikey": "उइके", "uike": "उइके", "porte": "पोर्ते", "dhurv": "ध्रुव", "sori": "सोरी",
  "ravi": "रवि", "rahul": "राहुल", "raj": "राज", "ramesh": "रमेश", "suresh": "सुरेश", "mahesh": "महेश", "dinesh": "दिनेश",
  "rakesh": "राकेश", "mukesh": "मुकेश", "anil": "अनिल", "sunil": "सुनील", "vijay": "विजय", "ajay": "अजय", "sanjay": "संजय",
  "amit": "अमित", "sumit": "सुमित", "manoj": "मनोज", "santosh": "संतोष", "ashok": "अशोक", "deepak": "दीपक", "pradeep": "प्रदीप",
  "sandeep": "संदीप", "kamal": "कमल", "madhu": "मधु", "sunita": "सुनीता", "anita": "अनीता", "geeta": "गीता", "gita": "गीता",
  "rekha": "रेखा", "pooja": "पूजा", "puja": "पूजा", "priya": "प्रिया", "neha": "नेहा", "krishna": "कृष्णा", "gopal": "गोपाल",
  "mohan": "मोहन", "sohan": "सोहन", "shyam": "श्याम", "ganesh": "गणेश", "narendra": "नरेंद्र", "rajesh": "राजेश", "naresh": "नरेश",
  "umesh": "उमेश", "hemant": "हेमंत", "bhupesh": "भूपेश", "vinod": "विनोद", "pramod": "प्रमोद", "arun": "अरुण", "varun": "वरुण",
  "tarun": "तरुण", "kiran": "किरण", "lalit": "ललित", "nitin": "नितिन", "sachin": "सचिन", "rohit": "रोहित", "mohit": "मोहित",
  "ankit": "अंकित", "ritesh": "रितेश", "hitesh": "हितेश", "nilesh": "नीलेश", "kamlesh": "कमलेश", "shailesh": "शैलेश",
  "devendra": "देवेंद्र", "mahendra": "महेंद्र", "surendra": "सुरेंद्र", "jitendra": "जितेंद्र", "virendra": "वीरेंद्र",
  "rajendra": "राजेंद्र", "chetan": "चेतन", "farhan": "फरहान", "bina": "बीना", "nishu": "निशु", "laxmi": "लक्ष्मी",
  "lakshmi": "लक्ष्मी", "shanti": "शांति", "savitri": "सावित्री", "kavita": "कविता", "anjali": "अंजलि", "ritu": "रितु",
  "sita": "सीता", "radha": "राधा", "usha": "उषा", "asha": "आशा", "meena": "मीना", "seema": "सीमा", "reena": "रीना",
  "mamta": "ममता", "manish": "मनीष", "ashish": "आशीष", "abhishek": "अभिषेक", "vikas": "विकास", "akash": "आकाश",
  "aakash": "आकाश", "prakash": "प्रकाश", "om": "ओम", "shiv": "शिव", "hari": "हरि", "gaurav": "गौरव", "saurabh": "सौरभ",
  "vivek": "विवेक", "alok": "आलोक", "anand": "आनंद", "arvind": "अरविंद", "bharat": "भरत", "dilip": "दिलीप", "durgesh": "दुर्गेश",
  "girish": "गिरीश", "harish": "हरीश", "jagdish": "जगदीश", "kishore": "किशोर", "kishor": "किशोर", "lokesh": "लोकेश",
  "mahendr": "महेंद्र", "nand": "नंद", "pawan": "पवन", "pankaj": "पंकज", "rajkumar": "राजकुमार", "ramkumar": "रामकुमार",
  "satish": "सतीश", "shankar": "शंकर", "tikeshwar": "टिकेश्वर", "uttam": "उत्तम", "yogesh": "योगेश", "md": "मो.", "mohd": "मो.",
  "nar": "नर", "narayan": "नारायण", "sukh": "सुख", "lata": "लता", "hem": "हेम", "bhupendra": "भूपेंद्र", "kant": "कांत", "nath": "नाथ",
  "prem": "प्रेम", "dev": "देव", "jeet": "जीत", "veer": "वीर", "vir": "वीर", "pal": "पाल", "raj": "राज", "rani": "रानी",
  "bala": "बाला", "kanti": "कांति", "mati": "मती", "bati": "बती", "bhai": "भाई", "ben": "बेन", "pyare": "प्यारे", "dhar": "धर",
  "mohammad": "मोहम्मद", "mohammed": "मोहम्मद", "smt": "श्रीमती", "shri": "श्री", "sri": "श्री", "dr": "डॉ.", "ji": "जी",
};

// English letters spoken in Hindi (for acronyms: SC → एससी, OBC → ओबीसी, RTI → आरटीआई).
const LETTERS = { a: "ए", b: "बी", c: "सी", d: "डी", e: "ई", f: "एफ", g: "जी", h: "एच", i: "आई", j: "जे", k: "के", l: "एल", m: "एम",
  n: "एन", o: "ओ", p: "पी", q: "क्यू", r: "आर", s: "एस", t: "टी", u: "यू", v: "वी", w: "डब्ल्यू", x: "एक्स", y: "वाई", z: "ज़ेड" };

// ---- Phonetic transliteration (Roman Hindi → Devanagari) -----------------------------------------------------------
const CONS = [
  ["ksh", "क्ष"], ["chh", "छ"], ["shh", "ष"], ["gya", "ज्ञ"], ["tr", null],
  ["kh", "ख"], ["gh", "घ"], ["ch", "च"], ["jh", "झ"], ["th", "थ"], ["dh", "ध"], ["ph", "फ"], ["bh", "भ"], ["sh", "श"],
  ["k", "क"], ["g", "ग"], ["c", "क"], ["j", "ज"], ["t", "त"], ["d", "द"], ["n", "न"], ["p", "प"], ["b", "ब"], ["m", "म"],
  ["y", "य"], ["r", "र"], ["l", "ल"], ["v", "व"], ["w", "व"], ["s", "स"], ["h", "ह"], ["f", "फ"], ["z", "ज़"], ["q", "क"], ["x", "क्स"],
].filter(([, d]) => d);
const VOW = [ // [roman, independent, matra]
  ["aa", "आ", "ा"], ["ai", "ऐ", "ै"], ["au", "औ", "ौ"], ["ee", "ई", "ी"], ["ii", "ई", "ी"], ["oo", "ऊ", "ू"], ["ou", "औ", "ौ"],
  ["a", "अ", ""], ["i", "इ", "ि"], ["u", "उ", "ु"], ["e", "ए", "े"], ["o", "ओ", "ो"],
];
const HALANT = "्";
const ANUSVARA = "ं";

function matchAt(list, w, i) {
  for (const it of list) if (w.startsWith(it[0], i)) return it;
  return null;
}

export function transliterateWord(word) {
  const w = String(word || "").toLowerCase();
  if (!/^[a-z]+$/.test(w)) return word;
  let out = "";
  let i = 0;
  let prevCons = false;   // the last thing written is a consonant still waiting for its vowel
  while (i < w.length) {
    const v = matchAt(VOW, w, i);
    if (v) {
      const atEnd = i + v[0].length === w.length;
      if (prevCons) {
        // A word-final "a" after a consonant is usually long in names (Sharma, Rekha); a final "i" is usually long too.
        if (v[0] === "a" && atEnd && w.length > 3 && !(w.endsWith("ra") && out.endsWith(HALANT + "र"))) out += "ा";
        else if (v[0] === "i" && atEnd && w.length > 3) out += "ी";
        else out += v[2];
      } else out += v[1];
      prevCons = false;
      i += v[0].length;
      continue;
    }
    const c = matchAt(CONS, w, i);
    if (!c) { i += 1; continue; }
    const next = i + c[0].length;
    const nextIsCons = next < w.length && !matchAt(VOW, w, next);
    // n / m before another consonant (not at the start) → anusvara: Chand → चंद, Sambhu → संभु.
    if ((c[0] === "n" || c[0] === "m") && nextIsCons && out && !prevCons && !["y", "h"].includes(w[next])) {
      out += ANUSVARA; i = next; continue;
    }
    if (prevCons) out += HALANT;   // two consonants in a row → a conjunct
    out += c[1];
    prevCons = true;
    i = next;
  }
  return out;
}

// Titles written with a dot in English: the Hindi form replaces "Smt." / "Shri." whole (डॉ. / मो. keep their own dot).
const ABBR = new Set(["smt", "shri", "sri", "dr", "md", "mohd", "km", "kum"]);
// A name made of known parts: Ramprasad → राम + प्रसाद, Kamalnarayan → कमल + नारायण (each part ≥ 3 letters).
function splitKnown(w, depth = 0) {
  if (depth > 2) return null;
  for (let i = w.length - 3; i >= 3; i--) {
    const a = w.slice(0, i), b = w.slice(i);
    if (!WORDS[a] || a.length < 3) continue;
    const rest = WORDS[b] && b.length >= 3 ? WORDS[b] : splitKnown(b, depth + 1);
    if (rest) return WORDS[a] + rest;
  }
  return null;
}

function lookupWord(raw, extra) {
  const lw = raw.toLowerCase();
  if (extra && extra[lw]) return extra[lw];
  if (lw in WORDS) return WORDS[lw];
  // acronyms: SC, ST, OBC, RTI, RWA, ASAP …
  if (/^[A-Z]{1,5}$/.test(raw)) return [...lw].map((ch) => LETTERS[ch] || ch).join("");
  return splitKnown(lw) || transliterateWord(raw);
}

// Convert one cell's text. `extra` = { "lower-case english": "हिंदी" } from Master Data (location / designation Hindi names).
export function toHindi(text, extra = {}) {
  const s = String(text ?? "");
  if (!s.trim() || DEVANAGARI.test(s) && !/[A-Za-z]/.test(s)) return s;
  const whole = s.trim().toLowerCase();
  if (extra[whole]) return extra[whole];
  if (PHRASES[whole]) return PHRASES[whole];
  // Split into words and separators; match the longest phrase starting at each word.
  const parts = s.split(/([^A-Za-zऀ-ॿ.'-]+)/);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i % 2 === 1 || !p) { out.push(p); continue; }
    // try phrases of up to 3 words: parts[i], sep, parts[i+2], sep, parts[i+4]
    let done = false;
    for (const n of [3, 2]) {
      if (i + (n - 1) * 2 >= parts.length) continue;
      const words = [];
      let ok = true;
      for (let k = 0; k < n; k++) {
        const wd = parts[i + k * 2];
        if (!wd || (k > 0 && !/^\s+$|^-$/.test(parts[i + k * 2 - 1]))) { ok = false; break; }
        words.push(wd.toLowerCase());
      }
      if (!ok) continue;
      const key = words.join(" ");
      const hit = extra[key] || PHRASES[key];
      if (hit) { out.push(hit); i += (n - 1) * 2; done = true; break; }
    }
    if (done) continue;
    if (DEVANAGARI.test(p)) { out.push(p); continue; }
    const m = /^([A-Za-z]+)(\.?)$/.exec(p);
    if (!m) { out.push(p.split(/([.'-])/).map((x) => (/^[A-Za-z]+$/.test(x) ? lookupWord(x, extra) : x)).join("")); continue; }
    const hw = lookupWord(m[1], extra);
    out.push(hw.endsWith(".") || ABBR.has(m[1].toLowerCase()) ? hw : hw + m[2]);
  }
  return out.join("").replace(/\s{2,}/g, " ").replace(/\s+,/g, ",").trim();
}

export function headingToHindi(label, extra = {}) {
  const l = String(label ?? "").trim().toLowerCase();
  return HEADINGS[l] || toHindi(label, extra);
}
