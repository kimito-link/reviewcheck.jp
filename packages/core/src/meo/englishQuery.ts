/**
 * 英語で探す人の検索語（例: "sushi kyoto"）を、店の業種と住所から決まった形で作る。純粋関数。
 *
 * - 業種: Places の primaryType を英語の言い方に直す（飲食・宿だけ。それ以外は作らない）。
 * - 場所: 住所の市（東京23区は区）を、辞書でローマ字にする。辞書に無ければ都道府県。
 *   どちらも引けなければ null（測らない）。
 */

const TYPE_WORDS: Record<string, string> = {
  sushi_restaurant: "sushi",
  ramen_restaurant: "ramen",
  japanese_restaurant: "japanese restaurant",
  japanese_izakaya_restaurant: "izakaya",
  izakaya_restaurant: "izakaya",
  yakiniku_restaurant: "yakiniku",
  yakitori_restaurant: "yakitori",
  tempura_restaurant: "tempura",
  tonkatsu_restaurant: "tonkatsu",
  udon_noodle_shop: "udon",
  soba_noodle_shop: "soba",
  noodle_shop: "noodles",
  cafe: "cafe",
  coffee_shop: "cafe",
  tea_house: "tea house",
  bar: "bar",
  wine_bar: "wine bar",
  bakery: "bakery",
  hotel: "hotel",
  japanese_inn: "ryokan",
  ryokan: "ryokan",
  hostel: "hostel",
  guest_house: "guest house",
  bed_and_breakfast: "bed and breakfast",
};

/** primaryType から英語の業種の言い方。飲食・宿以外は null。 */
export function englishTypeWord(primaryType: string | undefined): string | null {
  if (!primaryType) return null;
  const direct = TYPE_WORDS[primaryType];
  if (direct) return direct;
  const m = primaryType.match(/^([a-z_]+)_restaurant$/);
  if (m && m[1]) return `${m[1].replace(/_/g, " ")} restaurant`;
  if (primaryType === "restaurant") return "restaurant";
  return null;
}

const PREFECTURES: Record<string, string> = {
  北海道: "hokkaido", 青森県: "aomori", 岩手県: "iwate", 宮城県: "miyagi", 秋田県: "akita",
  山形県: "yamagata", 福島県: "fukushima", 茨城県: "ibaraki", 栃木県: "tochigi", 群馬県: "gunma",
  埼玉県: "saitama", 千葉県: "chiba", 東京都: "tokyo", 神奈川県: "kanagawa", 新潟県: "niigata",
  富山県: "toyama", 石川県: "ishikawa", 福井県: "fukui", 山梨県: "yamanashi", 長野県: "nagano",
  岐阜県: "gifu", 静岡県: "shizuoka", 愛知県: "aichi", 三重県: "mie", 滋賀県: "shiga",
  京都府: "kyoto", 大阪府: "osaka", 兵庫県: "hyogo", 奈良県: "nara", 和歌山県: "wakayama",
  鳥取県: "tottori", 島根県: "shimane", 岡山県: "okayama", 広島県: "hiroshima", 山口県: "yamaguchi",
  徳島県: "tokushima", 香川県: "kagawa", 愛媛県: "ehime", 高知県: "kochi", 福岡県: "fukuoka",
  佐賀県: "saga", 長崎県: "nagasaki", 熊本県: "kumamoto", 大分県: "oita", 宮崎県: "miyazaki",
  鹿児島県: "kagoshima", 沖縄県: "okinawa",
};

const CITIES: Record<string, string> = {
  札幌市: "sapporo", 函館市: "hakodate", 小樽市: "otaru", 旭川市: "asahikawa", 仙台市: "sendai",
  青森市: "aomori", 盛岡市: "morioka", 秋田市: "akita", 山形市: "yamagata", 福島市: "fukushima",
  水戸市: "mito", 宇都宮市: "utsunomiya", 日光市: "nikko", 前橋市: "maebashi", さいたま市: "saitama",
  千葉市: "chiba", 横浜市: "yokohama", 川崎市: "kawasaki", 相模原市: "sagamihara", 鎌倉市: "kamakura",
  横須賀市: "yokosuka", 藤沢市: "fujisawa", 新潟市: "niigata", 富山市: "toyama", 金沢市: "kanazawa",
  福井市: "fukui", 甲府市: "kofu", 長野市: "nagano", 松本市: "matsumoto", 諏訪市: "suwa",
  岐阜市: "gifu", 高山市: "takayama", 静岡市: "shizuoka", 浜松市: "hamamatsu", 熱海市: "atami",
  伊東市: "ito", 名古屋市: "nagoya", 津市: "tsu", 伊勢市: "ise", 大津市: "otsu",
  京都市: "kyoto", 宇治市: "uji", 大阪市: "osaka", 堺市: "sakai", 神戸市: "kobe",
  姫路市: "himeji", 奈良市: "nara", 和歌山市: "wakayama", 鳥取市: "tottori", 松江市: "matsue",
  岡山市: "okayama", 倉敷市: "kurashiki", 広島市: "hiroshima", 尾道市: "onomichi", 廿日市市: "hatsukaichi",
  山口市: "yamaguchi", 下関市: "shimonoseki", 徳島市: "tokushima", 高松市: "takamatsu", 松山市: "matsuyama",
  高知市: "kochi", 北九州市: "kitakyushu", 福岡市: "fukuoka", 佐賀市: "saga", 長崎市: "nagasaki",
  熊本市: "kumamoto", 大分市: "oita", 別府市: "beppu", 宮崎市: "miyazaki", 鹿児島市: "kagoshima",
  那覇市: "naha",
};

const TOKYO_WARDS: Record<string, string> = {
  千代田区: "chiyoda", 中央区: "chuo", 港区: "minato", 新宿区: "shinjuku", 文京区: "bunkyo",
  台東区: "taito", 墨田区: "sumida", 江東区: "koto", 品川区: "shinagawa", 目黒区: "meguro",
  大田区: "ota", 世田谷区: "setagaya", 渋谷区: "shibuya", 中野区: "nakano", 杉並区: "suginami",
  豊島区: "toshima", 北区: "kita", 荒川区: "arakawa", 板橋区: "itabashi", 練馬区: "nerima",
  足立区: "adachi", 葛飾区: "katsushika", 江戸川区: "edogawa",
};

/** 住所から英語の地名。東京23区は区、それ以外は市、引けなければ都道府県。 */
export function englishPlaceWord(address: string | undefined): string | null {
  if (!address) return null;
  const a = address
    .trim()
    .replace(/^日本[、,]?\s*/, "")
    .replace(/^〒?\s*\d{3}-?\d{4}\s*/, "")
    .replace(/^日本[、,]?\s*/, "");
  const pref = Object.keys(PREFECTURES).find((p) => a.startsWith(p));
  if (!pref) return null;
  const rest = a.slice(pref.length);
  if (pref === "東京都") {
    const ward = Object.keys(TOKYO_WARDS).find((w) => rest.startsWith(w));
    if (ward) return TOKYO_WARDS[ward]!;
  }
  const city = Object.keys(CITIES).find((c) => rest.startsWith(c));
  if (city) return CITIES[city]!;
  return PREFECTURES[pref]!;
}

/** 英語の検索語（例: "sushi kyoto"）。作れなければ null。 */
export function buildEnglishSearchQuery(
  primaryType: string | undefined,
  address: string | undefined,
): string | null {
  const type = englishTypeWord(primaryType);
  const place = englishPlaceWord(address);
  if (!type || !place) return null;
  return `${type} ${place}`;
}
