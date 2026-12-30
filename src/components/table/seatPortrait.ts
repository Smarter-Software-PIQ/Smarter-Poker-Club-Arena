import { avatarCrownTop } from './avatarCrownBounds';
import { generatedPortrait } from './generatedPortrait';
/** Art direction for the table only. Each value is the crown-to-chest
 * window in hundredths of the original canvas, including headwear.
 * The two density variants share a composition. Keep profile art intact. */
const chestWindow: Readonly<Record<string, number>> = {
  custom_bud33_bc20109ec08f: 55,
  custom_butter_1ea1bc1e847b: 53,
  custom_chitownballn_1d3410183e72: 53,
  custom_complete_0131b099c918d884: 53,
  custom_complete_0da1fb1798f3cae1: 54,
  custom_complete_10532176e04b308b: 56,
  custom_complete_18f0699283328e6e: 66,
  custom_complete_3cc909ae5d88316a: 54,
  custom_complete_42fd8b6f6c4ad623: 54,
  custom_complete_433068844d76bfbb: 55,
  custom_complete_4342d338731689df: 53,
  custom_complete_4b54611bbfb7d88b: 53,
  custom_complete_5444979bbcd6722d: 54,
  custom_complete_6cb197d65578c31b: 64,
  custom_complete_73072f2a2aa98d3d: 61,
  custom_complete_7f10ed2af667ba12: 52,
  custom_complete_7f51ed15dea5bdf9: 57,
  custom_complete_7f7b826d18995340: 69,
  custom_complete_843ce7ea72fe7a0d: 65,
  custom_complete_a837b0680094f110: 53,
  custom_complete_c109592c8cfaddb0: 53,
  custom_complete_c5f5a8c1b7012b74: 56,
  custom_complete_d26e7f051db82666: 52,
  custom_complete_d37c37f20ee2cad3: 53,
  custom_complete_fe70c4d8bb381471: 51,
  custom_farmboy13_bc51f3d69429: 53,
  custom_kaelastacks_20261105: 55,
  custom_roughryder_7a75f38267b7: 53,
  custom_slacky_14b3e77af33d: 52,
  custom_therake_60f4c9cb02ef: 54,
  custom_twin2983_532ff2c9e09d: 54,
  custom_whytegold502_9c94404b35df: 54,
  free_android: 46,
  free_aztec: 54,
  free_business: 45,
  free_chef: 57,
  free_cowboy: 51,
  free_cyborg: 52,
  free_detective: 51,
  free_fox: 53,
  free_geisha: 53,
  free_knight: 57,
  free_lion: 59,
  free_musician: 49,
  free_ninja: 55,
  free_owl: 59,
  free_penguin: 56,
  free_pirate: 57,
  free_rockstar: 56,
  free_samurai: 48,
  free_shark: 54,
  free_shiba: 59,
  free_space_commander: 47,
  free_teacher: 50,
  free_viking: 58,
  free_wizard: 61,
  vip_alien: 53,
  vip_alien_overlord: 62,
  vip_angel: 48,
  vip_arctic_explorer: 52,
  vip_artist: 52,
  vip_astronaut: 44,
  vip_aztec_warrior: 59,
  vip_badger: 56,
  vip_basketball: 50,
  vip_bear: 53,
  vip_bounty_hunter: 48,
  vip_boxer: 46,
  vip_bull: 48,
  vip_business_cat: 49,
  vip_casino_dealer: 49,
  vip_club25_amethyst: 66,
  vip_club25_astronomer: 68,
  vip_club25_aviator: 68,
  vip_club25_axolotl: 66,
  vip_club25_bison: 68,
  vip_club25_butterfly: 68,
  vip_club25_chess: 68,
  vip_club25_diver: 68,
  vip_club25_falconer: 68,
  vip_club25_flamingo: 68,
  vip_club25_goldsmith: 67,
  vip_club25_harlequin: 68,
  vip_club25_jade: 68,
  vip_club25_logger: 68,
  vip_club25_mantis: 68,
  vip_club25_marshal: 68,
  vip_club25_morel: 68,
  vip_club25_octopus: 68,
  vip_club25_pangolin: 63,
  vip_club25_porcelain: 65,
  vip_club25_rhino: 68,
  vip_club25_sabre: 68,
  vip_club25_smokejumper: 68,
  vip_club25_tide: 68,
  vip_club25_vintner: 68,
  vip_country: 43,
  vip_cyber_assassin: 47,
  vip_cyber_punk: 52,
  vip_dancer: 51,
  vip_director: 52,
  vip_dj: 49,
  vip_dragon: 54,
  vip_eagle: 60,
  vip_elite_cyborg: 48,
  vip_fire_demon: 50,
  vip_football: 53,
  vip_galactic_emperor: 50,
  vip_geisha_master: 53,
  vip_gladiator: 50,
  vip_gorilla: 54,
  vip_grumpy_cat: 61,
  vip_hacker: 52,
  vip_hollywood: 56,
  vip_ice_queen: 46,
  vip_jazz: 54,
  vip_liberty: 58,
  vip_luchador: 41,
  vip_mad_scientist: 54,
  vip_mecha_pilot: 47,
  vip_mobster: 49,
  vip_monarch: 49,
  vip_mummy: 57,
  vip_neon_ninja: 47,
  vip_panther: 51,
  vip_phantom: 50,
  vip_pharaoh: 53,
  vip_phoenix: 60,
  vip_physicist: 54,
  vip_plague_doctor: 58,
  vip_politician: 47,
  vip_pug: 58,
  vip_rapper: 50,
  vip_rock_legend: 54,
  vip_royal_guard: 45,
  vip_samurai_cyborg: 46,
  vip_secret_agent: 52,
  vip_silent_actor: 52,
  vip_soccer: 45,
  vip_sorceress: 48,
  vip_space_pioneer: 50,
  vip_space_pirate: 53,
  vip_space_ranger: 46,
  vip_spartan: 54,
  vip_steampunk_inventor: 50,
  vip_street_racer: 47,
  vip_tech_mogul: 53,
  vip_tiger_boss: 49,
  vip_unicorn: 61,
  vip_vampire: 51,
  vip_vampire_hunter: 48,
  vip_vigilante: 43,
  vip_viking_warrior: 57,
  vip_voodoo_priest: 53,
  vip_wolf: 65,
  vip_wrestler: 42,
  vip_yakuza: 45,
};

function chestPortrait(url: string) {
  const key = /\/avatars\/table\/([\w-]+)(?:@2x)?\.(?:webp|png)(?:[?#]|$)/i.exec(url)?.[1];
  const generated = /\/custom-avatars\/(generated\/[^?#]+)/i.exec(url)?.[1];
  if (generated) return generatedPortrait(generated);
  // Commissioned square uploads share the same 57px crown in 512px art.
  if (/\/custom-avatars\/avatars\/free\/owner_[^/?#]+\.png(?:[?#]|$)/i.test(url))
    return { start: 0.1, height: 0.68, aspect: 1 / 0.68 };
  if (!key) return undefined;
  const square = key.startsWith('custom_');
  const height =
    (Object.prototype.hasOwnProperty.call(chestWindow, key) ? chestWindow[key] : square ? 68 : 53) /
    100;
  const start = Math.min(1 - height, Math.max(0, avatarCrownTop(url) - 0.012));
  return { height, start, aspect: (square ? 1 : 125 / 170) / height };
}

// Keep wide heads inside the narrow strip beside the community cards.
// Preserve the crown and source aspect at both image densities.
export function seatPortrait(url: string, lane = 'chest') {
  const crop = chestPortrait(url);
  if (!crop || lane === 'chest') return crop;
  const middle = lane === 'middle';
  const minimum =
    middle && url.includes('/free_owl')
      ? 0.84
      : middle && url.includes('/vip_tiger_boss')
        ? 0.68
        : 0;
  const height = Math.min(
    0.99,
    1 - crop.start,
    Math.max(minimum, crop.height * (lane === 'cap' ? 1.22 : middle ? 1.15 : 1.05))
  );
  return { ...crop, height, aspect: (crop.aspect * crop.height) / height };
}
