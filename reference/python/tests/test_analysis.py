import chess

from chessreview.analysis import (
    build_review,
    classify,
    estimate_rating,
    game_phase,
    is_recapture,
    load_game,
    move_accuracy,
    opening_book,
    see,
    win_percent,
)


def test_win_percent_is_symmetric_and_monotonic():
    assert win_percent(0) == 50
    assert abs(win_percent(300) + win_percent(-300) - 100) < 1e-9
    assert win_percent(100) < win_percent(200) < win_percent(1000)


def test_accuracy_is_100_for_no_loss_and_falls_with_loss():
    assert move_accuracy(60, 60) > 99.9
    assert move_accuracy(60, 30) < move_accuracy(60, 50) < move_accuracy(60, 59)


def test_classify_thresholds():
    assert classify(0, True) == "Best"
    assert classify(1.5, False) == "Excellent"
    assert classify(4, False) == "Good"
    assert classify(9, False) == "Inaccuracy"
    assert classify(15, False) == "Mistake"
    assert classify(25, False) == "Blunder"


def mv(uci):
    return chess.Move.from_uci(uci)


def test_see_piece_onto_pawn_guarded_square_loses_the_piece():
    # Black pawn d6 guards c5; the undefended bishop walking there is simply lost.
    assert see(chess.Board("4k3/8/3p4/8/8/8/5B2/4K3 w - - 0 1"), mv("f2c5")) == -3


def test_see_free_pawn_is_one():
    # Rook takes an undefended pawn.
    assert see(chess.Board("4k3/8/8/3p4/8/8/8/3RK3 w - - 0 1"), mv("d1d5")) == 1


def test_see_pawn_trade_is_even():
    # exd5 cxd5: a pawn for a pawn.
    assert see(chess.Board("4k3/8/2p5/3p4/4P3/8/8/4K3 w - - 0 1"), mv("e4d5")) == 0


def test_see_quiet_safe_move_is_zero():
    assert see(chess.Board(), mv("g1f3")) == 0


def test_opening_book_knows_common_lines_but_not_nonsense():
    book, named = opening_book()
    b = chess.Board()
    for san in ("e4", "e5", "Nf3", "Nc6", "Bb5"):
        b.push_san(san)
    assert b.epd() in book and b.epd() in named  # Ruy Lopez
    b = chess.Board()
    for san in ("a4", "h5", "a5", "h4"):
        b.push_san(san)
    assert b.epd() not in book


def test_game_phase():
    assert game_phase(chess.Board()) == "opening"
    assert game_phase(chess.Board("r3k2r/pppq1ppp/2n1pn2/3p4/3P4/2N1PN2/PPPQ1PPP/R3K2R w KQkq - 0 12")) == "middlegame"
    assert game_phase(chess.Board("4k3/pp3ppp/8/8/8/8/PP3PPP/R3K2R w - - 0 30")) == "endgame"


def test_rating_estimate_falls_as_acpl_rises_and_is_clamped():
    assert estimate_rating(10) > estimate_rating(40) > estimate_rating(120)
    assert 100 <= estimate_rating(0) <= 3000 and estimate_rating(10_000) == 100


def test_is_recapture():
    board = chess.Board()
    for san in ["e4", "d5"]:
        board.push_san(san)
    exd5 = board.parse_san("exd5")
    after = board.copy()
    after.push(exd5)
    assert is_recapture(board, exd5, after, after.parse_san("Qxd5"))
    assert not is_recapture(board, exd5, after, after.parse_san("Nf6"))  # not a capture
    quiet = board.parse_san("Nf3")
    after_quiet = board.copy()
    after_quiet.push(quiet)
    assert not is_recapture(board, quiet, after_quiet, after_quiet.parse_san("dxe4"))  # nothing was taken
    assert not is_recapture(board, None, board, exd5)  # the first move of the game


def test_great_is_not_given_for_taking_back():
    def label_of_last(pgn):
        game, positions, played = load_game(pgn)
        infos = [{"cp": 0, "mate": None, "best": mv, "second_cp": None} for mv in played]
        infos.append({"cp": 0, "mate": None, "best": None, "second_cp": None})
        # The last move is the only one that holds: the runner-up loses a piece.
        infos[-2]["second_cp"] = 300 if positions[-2].turn == chess.BLACK else -300
        return build_review(game, positions, played, infos).moves[-1].label

    # 3... Qxd5 takes back the pawn that just captured on d5: forced, but not great.
    assert label_of_last("1. e4 d5 2. exd5 Nf6 3. Nc3 Nxd5 4. Nxd5 Qxd5 *") == "Best"
    # The same engine verdict on a move that is not a recapture still earns Great.
    assert label_of_last("1. e4 d5 2. exd5 Nf6 3. Nc3 Nxd5 4. Nxd5 Qd6 *") == "Great"


def test_miss_requires_staying_at_least_even_for_both_colours():
    def second_move_label(pgn, cps):
        game, positions, played = load_game(pgn)
        # Non-best moves so loss is measured from cps.
        infos = [{"cp": cp, "mate": None, "best": None, "second_cp": None} for cp in cps]
        return build_review(game, positions, played, infos).moves[1].label

    # Black to move after White blunders (0 -> -300, White loses ~25%):
    # - Black drops from -300 to -100 (win_after > 50) -> Miss
    assert second_move_label("1. e4 e5 *", [0, -300, -100]) == "Miss"
    # - Black drops from -300 to 0 (win_after == 50 exact boundary) -> Miss
    assert second_move_label("1. e4 e5 *", [0, -300, 0]) == "Miss"
    # - Black drops from -200 to +100 (loss ~27% -> Blunder, win_after < 50) -> Blunder
    assert second_move_label("1. e4 e5 *", [0, -200, 100]) == "Blunder"
    # - Black drops from -150 to +50 (loss ~18% -> Mistake, win_after < 50) -> Mistake
    assert second_move_label("1. e4 e5 *", [0, -150, 50]) == "Mistake"

    # White to move after Black blunders on move 2 (0 -> +300, Black loses ~25%):
    def third_move_label(cps):
        game, positions, played = load_game("1. e4 e5 2. Nf3 *")
        infos = [{"cp": cp, "mate": None, "best": None, "second_cp": None} for cp in cps]
        return build_review(game, positions, played, infos).moves[2].label

    # - White stays > 50 -> Miss
    assert third_move_label([0, 0, 300, 100]) == "Miss"
    # - White lands on exact 50% (cp == 0) -> Miss
    assert third_move_label([0, 0, 300, 0]) == "Miss"
    # - White drops below 50% with Mistake loss -> Mistake
    assert third_move_label([0, 0, 150, -50]) == "Mistake"
    # - White drops below 50% with Blunder loss -> Blunder
    assert third_move_label([0, 0, 200, -100]) == "Blunder"


def test_brilliant_v7_conditions():
    # Position where White's bishop sacrifice on c5 has SEE == -3 (pawn d6 guards c5).
    fen = "4k3/8/3p4/8/8/8/5B2/4K3 w - - 0 1"

    def label_for(cp_before, cp_after, second_cp, best_uci="f2c5"):
        pgn = f'[SetUp "1"]\n[FEN "{fen}"]\n\n1. Bc5 *\n'
        game, positions, played = load_game(pgn)
        infos = [
            {"cp": cp_before, "mate": None, "best": mv(best_uci), "second_cp": second_cp},
            {"cp": cp_after, "mate": None, "best": None, "second_cp": None},
        ]
        return build_review(game, positions, played, infos).moves[0].label

    # Passing case: is_best, not recapture, SEE <= -2, 25 <= w_before <= 75, w_after >= 45, gap >= 4 (~50% vs ~40%).
    assert label_for(0, 0, -110) == "Brilliant"
    # Failing: not engine #1 even with 0 loss -> Excellent (not Brilliant).
    assert label_for(0, 0, -110, best_uci="f2e3") == "Excellent"
    # Failing: gap < 4 (50% vs 48.2%, gap ~1.8%) -> Best.
    assert label_for(0, 0, -20) == "Best"
    # Failing: gap is None -> Best.
    assert label_for(0, 0, None) == "Best"
    # Failing: w_before > 75 (cp 350 -> ~78.4%) -> Best.
    assert label_for(350, 350, 0) == "Best"

    # Failing: recapture with SEE <= -2 (Rook recaptures knight on h5 defended by g6 pawn) -> not Brilliant.
    # Black captures a white pawn on h5 (Nxh5), White recaptures Rxh5 (SEE == -2, recapture).
    recap_fen = "4k3/8/5np1/7P/8/8/8/4K2R b - - 0 1"
    pgn = f'[SetUp "1"]\n[FEN "{recap_fen}"]\n\n1... Nxh5 2. Rxh5 *\n'
    game, positions, played = load_game(pgn)
    infos = [
        {"cp": 0, "mate": None, "best": played[0], "second_cp": None},
        {"cp": 0, "mate": None, "best": played[1], "second_cp": -150},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(game, positions, played, infos).moves[1].label == "Best"


def test_great_excludes_obvious_captures_and_two_move_check_escapes():
    # Obvious capture with SEE >= 2: pawn takes undefended knight (SEE == 3) -> Best, not Great.
    cap_fen = "4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 1"
    pgn = f'[SetUp "1"]\n[FEN "{cap_fen}"]\n\n1. exd5 *\n'
    game, positions, played = load_game(pgn)
    infos = [
        {"cp": 0, "mate": None, "best": played[0], "second_cp": -400},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(game, positions, played, infos).moves[0].label == "Best"

    # Capture with SEE == 2 (pawn takes defended knight: 3 - 1 = 2) -> Best, not Great.
    cap2_fen = "4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1"
    pgn2 = f'[SetUp "1"]\n[FEN "{cap2_fen}"]\n\n1. exd5 *\n'
    game2, positions2, played2 = load_game(pgn2)
    infos2 = [
        {"cp": 0, "mate": None, "best": played2[0], "second_cp": -400},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(game2, positions2, played2, infos2).moves[0].label == "Best"

    # Capture with SEE == 1 (pawn takes undefended pawn) -> still Great.
    cap1_fen = "4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1"
    pgn1 = f'[SetUp "1"]\n[FEN "{cap1_fen}"]\n\n1. exd5 *\n'
    game1, positions1, played1 = load_game(pgn1)
    infos1 = [
        {"cp": 0, "mate": None, "best": played1[0], "second_cp": -400},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(game1, positions1, played1, infos1).moves[0].label == "Great"

    # King on h1 in check from Rh8; pawn on g2, rook on f3 -> legal moves: Kg1, Rh3 (2 legal moves) -> Best.
    chk2_fen = "4k2r/8/8/8/8/5R2/6P1/7K w - - 0 1"
    pgn_c2 = f'[SetUp "1"]\n[FEN "{chk2_fen}"]\n\n1. Kg1 *\n'
    gc2, pc2, plc2 = load_game(pgn_c2)
    assert pc2[0].is_check() and pc2[0].legal_moves.count() == 2
    ic2 = [
        {"cp": 0, "mate": None, "best": plc2[0], "second_cp": -400},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(gc2, pc2, plc2, ic2).moves[0].label == "Best"

    # Check escape with 3 legal moves (remove pawn on g2 -> Kg1, Kg2, Rh3 = 3 legal moves) -> still Great.
    chk3_fen = "4k2r/8/8/8/8/5R2/8/7K w - - 0 1"
    pgn_c3 = f'[SetUp "1"]\n[FEN "{chk3_fen}"]\n\n1. Kg1 *\n'
    gc3, pc3, plc3 = load_game(pgn_c3)
    assert pc3[0].is_check() and pc3[0].legal_moves.count() == 3
    ic3 = [
        {"cp": 0, "mate": None, "best": plc3[0], "second_cp": -400},
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(gc3, pc3, plc3, ic3).moves[0].label == "Great"


def test_miss_excludes_moves_that_hang_material():
    # After Black blunders (0 -> +400, Black loses >30%), White stays >= 50% (+50)
    # but hangs a bishop on c5 guarded by d6 (SEE == -3) -> stays Blunder, not Miss.
    fen = "4k3/8/3p4/8/8/8/5B2/4K3 b - - 0 1"
    pgn = f'[SetUp "1"]\n[FEN "{fen}"]\n\n1... Kd7 2. Bc5 *\n'
    game, positions, played = load_game(pgn)
    infos = [
        {"cp": 0, "mate": None, "best": None, "second_cp": None},
        {"cp": 400, "mate": None, "best": None, "second_cp": None},
        {"cp": 50, "mate": None, "best": None, "second_cp": None},
    ]
    assert build_review(game, positions, played, infos).moves[1].label == "Blunder"

    # Same eval drop on a safe move (SEE == 0, Bd4) -> still Miss.
    pgn_safe = f'[SetUp "1"]\n[FEN "{fen}"]\n\n1... Kd7 2. Bd4 *\n'
    gs, ps, pls = load_game(pgn_safe)
    assert build_review(gs, ps, pls, infos).moves[1].label == "Miss"
