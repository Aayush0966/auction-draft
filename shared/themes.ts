import { collections } from './collections';

const L = (s: string) => s.split(',');
// Each theme needs at least 34 items (8 players x 4 slots + 2 spare). Add your own themes here.
export const THEMES: Record<string, string[]> = {
  'Mixed collection': collections.flatMap(c => c.lots.map(lot => lot.name)),
  'Dream house': L("Supercar,Games room,Recording studio,Golf simulator,Tennis court,Private gym,Mansion,Cinema room,Pool,Wine cellar,Helipad,Rooftop garden,Library,Sauna,Bowling lane,Home spa,Observatory,Boat dock,Arcade,Guest cottage,Chef's kitchen,Ski lift,Basketball court,Hot tub,Treehouse,Panic room,Private beach,Vineyard,Indoor waterfall,Podcast studio,Go-kart track,Aquarium wall,Climbing wall,Secret bar"),
  'Food menu': L("Burrito,Chinese,Pizza,Dumplings,Ramen,Shawarma,Barbecue,Tacos,Sushi,Burger,Pasta,Curry,Fried chicken,Pho,Paella,Falafel,Steak,Poutine,Lasagne,Kebab,Pancakes,Dim sum,Fish and chips,Nachos,Bao buns,Risotto,Bibimbap,Gyoza,Lobster roll,Mac and cheese,Pad thai,Empanadas,Pierogi,Hot pot"),
  'Avengers': L("Iron Man,Captain America,Thor,Hulk,Black Widow,Hawkeye,Spider-Man,Black Panther,Doctor Strange,Ant-Man,Scarlet Witch,Vision,Captain Marvel,Falcon,Winter Soldier,Loki,Thanos,Star-Lord,Groot,Rocket Raccoon,War Machine,Wasp,Nick Fury,Pepper Potts,Gamora,Drax,Nebula,Mantis,Okoye,Shuri,Wong,Valkyrie,Korg,Ultron"),
};
