"""Journal permanent des parties, et leçons que l'IA en tire.

Chaque partie est écrite dans « journaux/<date>_<identifiant>.jsonl », une
ligne JSON par événement :

- partie     : factions, joueurs, niveau de l'IA, plan de jeu choisi ;
- coup       : une action (production dévoilée, déplacement, attaque, sort…) ;
- position   : toutes les pièces et ressources, au début des manœuvres ;
- annulation : le joueur est revenu en arrière (coups suivants effacés) ;
- fin        : gagnant, nombre de tours, statistiques tour par tour.

Rapport des parties enregistrées : python journal_parties.py
"""

import json
import math
import random
import re
import threading
import time
from pathlib import Path

DOSSIER = Path(__file__).resolve().parent / "journaux"
VERSION = 1
CHAMPS_COUP = (
    "seq", "round", "turn", "owner", "phase", "kind", "text",
    "actor_name", "actor_ids", "target_name", "unit_id", "moves", "spawns",
)
CHAMPS_DEGATS = ("id", "name", "owner", "kind", "pos", "damage", "heal", "left", "destroyed", "status")

_verrou = threading.RLock()
_suivi = {}    # identifiant -> {"fichier", "seq", "tours", "fin"}
_lectures = {}  # chemin -> (date, taille, partie)


# ------------------------------------------------------------
# Écriture
# ------------------------------------------------------------

def _identifiant(bundle):
    brut = str(bundle.get("game_id") or "")
    return brut if re.fullmatch(r"[0-9a-fA-F]{8,64}", brut) else None


def _ajouter(fichier, lignes):
    if not lignes:
        return
    with open(fichier, "a", encoding="utf-8", newline="\n") as sortie:
        sortie.write("".join(
            json.dumps(ligne, ensure_ascii=False, separators=(",", ":")) + "\n" for ligne in lignes
        ))


def _coup(entree):
    ligne = {"type": "coup", **{c: entree[c] for c in CHAMPS_COUP if entree.get(c) not in (None, [], "")}}
    degats = [{c: h[c] for c in CHAMPS_DEGATS if c in h} for h in entree.get("hits") or []]
    if degats:
        ligne["hits"] = degats
    return ligne


def _position(g):
    return {
        "type": "position",
        "tour": g["turn"],
        "seq": int(g.get("fx_seq", 0)),
        "premier": g["first"],
        "joueurs": [
            {c: j.get(c) for c in ("gold", "mana", "age", "bases", "pv", "upgrades", "units_built")}
            for j in g["players"]
        ],
        "pieces": g["entities"],
    }


def _reprendre(identifiant):
    """Partie déjà commencée (serveur relancé) : où en est son fichier ?"""
    for fichier in DOSSIER.glob(f"*_{identifiant[:12]}.jsonl"):
        partie = lire_partie(fichier)
        if partie is not None and partie["infos"].get("id") == identifiant:
            return {
                "fichier": fichier,
                "seq": max((c["seq"] for c in partie["coups"]), default=0),
                "tours": {p["tour"] for p in partie["positions"]},
                "fin": partie["fin"] is not None,
            }
    return None


def enregistrer(bundle, infos, abandon=None):
    """Ajoute au fichier ce qui s'est passé depuis le dernier appel.

    « infos » décrit la partie (mode, joueurs, factions…) et n'est écrit
    qu'une fois ; « abandon » est le siège du joueur qui a quitté. Renvoie le fichier, ou None si la partie n'est pas suivie."""
    identifiant = _identifiant(bundle)
    if identifiant is None:
        return None
    g = bundle["game"]
    with _verrou:
        DOSSIER.mkdir(exist_ok=True)
        suivi = _suivi.get(identifiant) or _reprendre(identifiant)
        lignes = []
        if suivi is None:
            if g.get("winner") is not None:
                return None  # partie déjà finie, jamais suivie
            nom = f"{time.strftime('%Y-%m-%d_%Hh%M')}_{identifiant[:12]}.jsonl"
            suivi = {"fichier": DOSSIER / nom, "seq": 0, "tours": set(), "fin": False}
            lignes.append({
                "type": "partie", "version": VERSION, "id": identifiant,
                "date": time.strftime("%Y-%m-%d %H:%M"), **infos,
            })
        _suivi[identifiant] = suivi

        seq = int(g.get("fx_seq", 0))
        if seq < suivi["seq"]:
            lignes.append({"type": "annulation", "retour": seq})
            suivi["seq"] = seq
            suivi["fin"] = False
            suivi["tours"] = {
                t for t in suivi["tours"] if t < g["turn"] or (t == g["turn"] and g["phase"] == "move")
            }
        lignes += [
            _coup(e) for e in g.get("journal") or [] if int(e.get("seq", 0)) > suivi["seq"]
        ]
        suivi["seq"] = seq
        if g["phase"] == "move" and g["turn"] not in suivi["tours"]:
            lignes.append(_position(g))
            suivi["tours"].add(g["turn"])
        if g.get("winner") is not None and not suivi["fin"]:
            lignes.append({
                "type": "fin", "gagnant": g["winner"], "tours": g["turn"],
                "abandon": abandon,
                "bases": [j.get("bases", 0) for j in g["players"]],
                "stats": g.get("stats") or [],
            })
            suivi["fin"] = True
        _ajouter(suivi["fichier"], lignes)
        return suivi["fichier"]


# ------------------------------------------------------------
# Lecture
# ------------------------------------------------------------

def _depart(coup):
    trajets = coup.get("moves") or []
    return trajets[0].get("from") if trajets else None


def interpreter(texte):
    """Texte d'un fichier -> partie, coups annulés retirés ; None si illisible."""
    infos, coups, positions, fin = None, [], [], None
    for brut in texte.splitlines():
        try:
            ligne = json.loads(brut)
        except ValueError:
            continue  # ligne coupée par un arrêt brutal
        if not isinstance(ligne, dict):
            continue
        genre = ligne.get("type")
        if genre == "partie":
            infos = ligne
        elif genre == "coup" and isinstance(ligne.get("seq"), int):
            if (
                coups and ligne.get("kind") == "move" and coups[-1].get("kind") == "move"
                and coups[-1].get("unit_id") == ligne.get("unit_id")
                and coups[-1].get("round") == ligne.get("round")
                and _depart(coups[-1]) == _depart(ligne)
            ):
                coups.pop()  # même activation : la nouvelle ligne contient tout le trajet
            coups.append(ligne)
        elif genre == "position" and isinstance(ligne.get("tour"), int):
            positions = [p for p in positions if p["tour"] != ligne["tour"]] + [ligne]
        elif genre == "annulation" and isinstance(ligne.get("retour"), int):
            coups = [c for c in coups if c["seq"] <= ligne["retour"]]
            positions = [p for p in positions if p.get("seq", 0) <= ligne["retour"]]
            fin = None
        elif genre == "fin":
            fin = ligne
    if not infos or len(infos.get("factions") or []) != 2:
        return None
    return {"infos": infos, "coups": coups, "positions": positions, "fin": fin}


def lire_partie(fichier):
    fichier = Path(fichier)
    try:
        etat = fichier.stat()
        connu = _lectures.get(fichier)
        if connu and connu[:2] == (etat.st_mtime_ns, etat.st_size):
            return connu[2]
        partie = interpreter(fichier.read_text(encoding="utf-8"))
    except (OSError, UnicodeError):
        return None
    _lectures[fichier] = (etat.st_mtime_ns, etat.st_size, partie)
    return partie


def lire_toutes():
    """Toutes les parties enregistrées, de la plus ancienne à la plus récente."""
    if not DOSSIER.is_dir():
        return []
    parties = (lire_partie(f) for f in sorted(DOSSIER.glob("*.jsonl")))
    return [p for p in parties if p is not None]


def importer(texte):
    """Ajoute une partie exportée d'ailleurs ; False si elle est déjà connue."""
    partie = interpreter(texte)
    identifiant = _identifiant({"game_id": partie["infos"].get("id")}) if partie else None
    if identifiant is None:
        raise ValueError("journal illisible")
    with _verrou:
        DOSSIER.mkdir(exist_ok=True)
        if any(DOSSIER.glob(f"*_{identifiant[:12]}.jsonl")):
            return False
        date = re.sub(r"[^0-9-]", "", str(partie["infos"].get("date") or "")[:10]) or "importee"
        (DOSSIER / f"{date}_{identifiant[:12]}.jsonl").write_text(texte, encoding="utf-8", newline="\n")
    return True


# ------------------------------------------------------------
# Leçons : ce que l'IA retient de ses parties contre un joueur
# ------------------------------------------------------------

PARTIES_RETENUES = 12     # les plus récentes : le joueur change de style
ATTAQUES = {"melee", "arrow", "rock", "fireball", "fire", "acid", "arcane", "ice", "dark", "explosion"}


def parties_contre(parties, joueur, faction_ia, faction_joueur):
    """Parties terminées de ce joueur contre l'IA, avec ces deux factions."""
    retenues = []
    for partie in parties:
        infos, fin = partie["infos"], partie["fin"]
        siege = infos.get("siege_ia")
        if fin is None or siege not in (0, 1) or infos.get("joueur") != joueur:
            continue
        if infos.get("claude"):
            continue  # Claude commandait : ce n'est pas la stratégie de l'IA
        if fin.get("abandon") is not None and fin.get("tours", 0) < 4:
            continue  # partie quittée aussitôt : elle n'apprend rien
        if infos["factions"][siege] == faction_ia and infos["factions"][1 - siege] == faction_joueur:
            retenues.append(partie)
    return retenues[-PARTIES_RETENUES:]


def bilan_unites(partie, siege, valeur):
    """{unité de ce camp: [valeur infligée, valeur perdue]} sur la partie."""
    bilan = {}
    for coup in partie["coups"]:
        for touche in coup.get("hits") or []:
            if not touche.get("damage"):
                continue
            prix = valeur(touche["name"], touche.get("kind"), float(touche["damage"]))
            if touche.get("owner") == siege:
                bilan.setdefault(touche["name"], [0.0, 0.0])[1] += prix
            elif coup.get("owner") == siege and coup.get("actor_name"):
                bilan.setdefault(coup["actor_name"], [0.0, 0.0])[0] += prix
    return bilan


def premiere_attaque(partie, siege_joueur):
    """Tour de la première attaque du joueur sur une base de l'IA."""
    for coup in partie["coups"]:
        if coup.get("owner") == siege_joueur and coup.get("kind") in ATTAQUES and any(
            h.get("kind") == "base" and h.get("owner") != siege_joueur for h in coup.get("hits") or []
        ):
            return coup.get("round")
    return None


def recrues(partie, siege):
    """{unité: nombre recruté} par ce camp."""
    total = {}
    for coup in partie["coups"]:
        if coup.get("owner") != siege or coup.get("kind") != "recruit":
            continue
        trouve = re.match(r"Recrute (?:(\d+) × )?(.+?) \(", coup.get("text") or "")
        if trouve:
            total[trouve.group(2)] = total.get(trouve.group(2), 0) + int(trouve.group(1) or 1)
    return total


def premier_combat(partie, siege_joueur):
    """Tour de la première attaque du joueur, sur n'importe quelle pièce de l'IA."""
    for coup in partie["coups"]:
        if coup.get("owner") == siege_joueur and coup.get("kind") in ATTAQUES and any(
            h.get("owner") not in (None, siege_joueur) for h in coup.get("hits") or []
        ):
            return coup.get("round")
    return None


def debut_de_partie(partie, siege_joueur):
    """(bases fondées en début de partie, unités militaires au tour 3) du joueur,
    lus dans les positions enregistrées ; (None, None) si elles manquent."""
    def compte(position, genre):
        return sum(
            1 for p in position.get("pieces") or []
            if p.get("owner") == siege_joueur and p.get("kind") == genre and not p.get("hero")
            and (genre != "unit" or p.get("name") != "Ouvrier")
        )
    positions = sorted(partie["positions"], key=lambda p: p["tour"])
    if not positions:
        return None, None
    depart = compte(positions[0], "base")
    debut = [p for p in positions if p["tour"] <= 4]
    fondees = max((compte(p, "base") for p in debut), default=depart) - depart
    tour3 = next((p for p in positions if p["tour"] >= 3), positions[-1])
    return max(0, fondees), compte(tour3, "unit")


def lecons(parties, valeur):
    """Résumé des parties contre un joueur (voir parties_contre).

    - plans    : {plan de l'IA: [victoires, défaites]} ;
    - unites   : {unité de l'IA: coefficient de production, entre 0,75 et 1,3} ;
    - joueur   : {unité du joueur: part de ses recrues} ;
    - assaut   : tour moyen de sa première attaque sur une base, ou None ;
    - contact, expansion, armee_t3 : style du joueur (voir plus bas)."""
    plans, cumuls, armee, assauts = {}, {}, {}, []
    contacts, fondations, armees_t3 = [], [], []
    for partie in parties:
        siege = partie["infos"]["siege_ia"]
        gagne = partie["fin"]["gagnant"] == siege
        score = plans.setdefault(partie["infos"].get("plan") or "principal", [0, 0])
        score[0 if gagne else 1] += 1
        recrutees = recrues(partie, siege)
        for nom, (inflige, perdu) in bilan_unites(partie, siege, valeur).items():
            if nom not in recrutees:
                continue  # bases et bâtiments : pas un choix de recrutement
            cumul = cumuls.setdefault(nom, [0.0, 0.0])
            cumul[0] += inflige
            cumul[1] += perdu
        for nom, nombre in recrues(partie, 1 - siege).items():
            armee[nom] = armee.get(nom, 0) + nombre
        tour = premiere_attaque(partie, 1 - siege)
        if tour is not None:
            assauts.append(tour)
        # Sans combat de toute la partie : le joueur n'a jamais attaqué.
        contacts.append(premier_combat(partie, 1 - siege) or (partie["fin"] or {}).get("tours", 10) + 1)
        fondees, militaires = debut_de_partie(partie, 1 - siege)
        if fondees is not None:
            fondations.append(fondees)
            armees_t3.append(militaires)
    unites = {}
    for nom, (inflige, perdu) in cumuls.items():
        if inflige + perdu < 600:
            continue  # trop peu de combats pour conclure
        # Un a priori d'échanges égaux évite de surréagir à une seule partie.
        rapport = (inflige + 800.0) / (perdu + 800.0)
        unites[nom] = max(0.75, min(1.3, math.sqrt(rapport)))
    total = sum(armee.values())
    return {
        "parties": len(parties),
        "plans": plans,
        "unites": unites,
        "joueur": {n: c / total for n, c in armee.items()} if total else {},
        "assaut": sum(assauts) / len(assauts) if assauts else None,
        # Style du joueur : premier combat (tour moyen), bases fondées en
        # début de partie et unités militaires au tour 3 (moyennes).
        "contact": sum(contacts) / len(contacts) if contacts else None,
        "expansion": sum(fondations) / len(fondations) if fondations else None,
        "armee_t3": sum(armees_t3) / len(armees_t3) if armees_t3 else None,
    }


def choisir_plan(plans, resultats, graine):
    """Plan de l'IA pour une nouvelle partie contre ce joueur.

    « plans » est classé du plus fort au moins fort en tournoi. Chaque plan
    part avec un crédit qui baisse avec son rang ; ses résultats contre le
    joueur font le reste (échantillonnage de Thompson) : un plan que le
    joueur sait battre est vite abandonné, un plan qui gagne revient."""
    if not plans:
        return None
    tirage = random.Random(str(graine))
    notes = []
    for rang, plan in enumerate(plans):
        gagnees, perdues = resultats.get(plan, (0, 0))
        credit = max(1.0, 4.0 - 1.5 * rang)
        notes.append((tirage.betavariate(credit + 2 * gagnees, 1.5 + 2 * perdues), -rang, plan))
    return max(notes)[2]


# ------------------------------------------------------------
# Rapport en ligne de commande
# ------------------------------------------------------------

def rapport(parties):
    lignes = [f"{len(parties)} partie(s) enregistrée(s) dans {DOSSIER}"]
    for partie in parties:
        infos, fin = partie["infos"], partie["fin"]
        noms = infos.get("noms_factions") or [str(f) for f in infos["factions"]]
        siege = infos.get("siege_ia")
        if fin is None:
            issue = "inachevée"
        elif fin["gagnant"] == -1:
            issue = "nulle"
        elif siege in (0, 1):
            issue = "gagnée par l'IA" if fin["gagnant"] == siege else "gagnée par le joueur"
        else:
            issue = f"gagnée par {noms[fin['gagnant']]}"
        tours = fin["tours"] if fin else max((c.get("round", 0) for c in partie["coups"]), default=0)
        lignes.append(
            f"\n{infos.get('date')} · {noms[0]} contre {noms[1]} · {infos.get('niveau') or infos.get('mode')}"
            f" · {issue} · {tours} tour(s) · {len(partie['coups'])} coups"
        )
        if siege not in (0, 1):
            continue
        assaut = premiere_attaque(partie, 1 - siege)
        lignes.append(
            f"  Plan de l'IA : {infos.get('plan') or 'principal'} · première base de l'IA attaquée : "
            + (f"tour {assaut}" if assaut is not None else "jamais")
        )
        for titre, camp in (("IA", siege), ("Joueur", 1 - siege)):
            production = sorted(recrues(partie, camp).items(), key=lambda x: (-x[1], x[0]))
            lignes.append(f"  Recrues {titre} : " + (", ".join(f"{c} {n}" for n, c in production) or "aucune"))
        bilan = bilan_unites(partie, siege, lambda _nom, _genre, degats: degats)
        lignes.append("  PF infligés / perdus par l'IA : " + (", ".join(
            f"{nom} {inflige:g}/{perdu:g}"
            for nom, (inflige, perdu) in sorted(bilan.items(), key=lambda x: -x[1][0])
        ) or "aucun combat"))
    return "\n".join(lignes)


if __name__ == "__main__":
    print(rapport(lire_toutes()))
