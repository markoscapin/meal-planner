// Example recipes shown to new accounts, in each supported language. Same ids across
// languages so switching language can swap the content without touching the plan.
export const EXAMPLES={
en:[
 {id:"ex1",name:"Lemon garlic pasta",time:20,servings:2,ingredients:["200 g spaghetti","3 cloves garlic","1 lemon","40 g parmesan","2 tbsp olive oil","Black pepper"],steps:["Boil the pasta in salted water.","Gently fry sliced garlic in the oil.","Toss pasta with garlic, lemon zest and juice, and parmesan.","Loosen with a splash of pasta water and season."]},
 {id:"ex2",name:"Overnight oats",time:5,servings:1,ingredients:["50 g rolled oats","120 ml milk","2 tbsp yogurt","1 tsp honey","Handful of berries"],steps:["Stir oats, milk, yogurt and honey in a jar.","Chill overnight.","Top with berries in the morning."]},
 {id:"ex3",name:"Chicken rice bowl",time:30,servings:2,ingredients:["2 chicken thighs","150 g rice","1 cucumber","2 tbsp soy sauce","1 tsp sesame oil","2 spring onions"],steps:["Cook the rice.","Pan-fry the chicken until golden, then slice.","Toss with soy sauce and sesame oil.","Serve over rice with cucumber and spring onion."]},
 {id:"ex4",name:"Tomato lentil soup",time:35,servings:4,ingredients:["200 g red lentils","1 can chopped tomatoes","1 onion","2 carrots","1 L vegetable stock","1 tsp cumin"],steps:["Soften chopped onion and carrot.","Add cumin, lentils, tomatoes and stock.","Simmer 25 minutes and blend if you like."]}],
it:[
 {id:"ex1",name:"Pasta aglio e limone",time:20,servings:2,ingredients:["200 g di spaghetti","3 spicchi d'aglio","1 limone","40 g di parmigiano","2 cucchiai di olio d'oliva","Pepe nero"],steps:["Cuoci la pasta in acqua salata.","Soffriggi dolcemente l'aglio a fettine nell'olio.","Salta la pasta con l'aglio, la scorza e il succo di limone e il parmigiano.","Allunga con un po' di acqua di cottura e aggiungi il pepe."]},
 {id:"ex2",name:"Overnight oats",time:5,servings:1,ingredients:["50 g di fiocchi d'avena","120 ml di latte","2 cucchiai di yogurt","1 cucchiaino di miele","Una manciata di frutti di bosco"],steps:["Mescola avena, latte, yogurt e miele in un barattolo.","Lascia in frigo per tutta la notte.","Al mattino aggiungi i frutti di bosco."]},
 {id:"ex3",name:"Bowl di riso e pollo",time:30,servings:2,ingredients:["2 sovracosce di pollo","150 g di riso","1 cetriolo","2 cucchiai di salsa di soia","1 cucchiaino di olio di sesamo","2 cipollotti"],steps:["Cuoci il riso.","Rosola il pollo in padella finché è dorato, poi taglialo a fette.","Condiscilo con salsa di soia e olio di sesamo.","Servi sul riso con cetriolo e cipollotto."]},
 {id:"ex4",name:"Zuppa di lenticchie e pomodoro",time:35,servings:4,ingredients:["200 g di lenticchie rosse","1 barattolo di pomodori a pezzi","1 cipolla","2 carote","1 l di brodo vegetale","1 cucchiaino di cumino"],steps:["Fai appassire cipolla e carote tritate.","Aggiungi cumino, lenticchie, pomodori e brodo.","Cuoci per 25 minuti e frulla se preferisci."]}],
ja:[
 {id:"ex1",name:"レモンガーリックパスタ",time:20,servings:2,ingredients:["スパゲッティ 200g","にんにく 3片","レモン 1個","パルメザンチーズ 40g","オリーブオイル 大さじ2","黒こしょう 少々"],steps:["塩を入れた湯でパスタをゆでる。","薄切りにしたにんにくをオイルで弱火で炒める。","パスタ、にんにく、レモンの皮と果汁、チーズを和える。","ゆで汁を少し加えてのばし、こしょうで味を調える。"]},
 {id:"ex2",name:"オーバーナイトオーツ",time:5,servings:1,ingredients:["オートミール 50g","牛乳 120ml","ヨーグルト 大さじ2","はちみつ 小さじ1","ベリー ひとつかみ"],steps:["瓶にオーツ、牛乳、ヨーグルト、はちみつを入れて混ぜる。","冷蔵庫で一晩置く。","朝、ベリーをのせる。"]},
 {id:"ex3",name:"チキンライスボウル",time:30,servings:2,ingredients:["鶏もも肉 2枚","米 150g","きゅうり 1本","しょうゆ 大さじ2","ごま油 小さじ1","小ねぎ 2本"],steps:["ごはんを炊く。","鶏肉をこんがり焼いて薄切りにする。","しょうゆとごま油で和える。","ごはんにのせ、きゅうりとねぎを添える。"]},
 {id:"ex4",name:"トマトとレンズ豆のスープ",time:35,servings:4,ingredients:["赤レンズ豆 200g","カットトマト缶 1缶","玉ねぎ 1個","にんじん 2本","野菜ブイヨン 1L","クミン 小さじ1"],steps:["刻んだ玉ねぎとにんじんをしんなりするまで炒める。","クミン、レンズ豆、トマト、ブイヨンを加える。","25分煮込み、好みでブレンダーにかける。"]}]
};

export const EXAMPLE_PLAN = { breakfast: "ex2", dinner: "ex1" };
