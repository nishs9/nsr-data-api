export interface RawSimResultRow {
    game_id: string;
    nflverse_game_id: string | null;
    season: number;
    week: number;
    game_type: string | null;
    gameday: string | null;
    weekday: string | null;
    gametime: string | null;
    away_team: string;
    home_team: string;
    expected_spread: number;
    home_win_prob: number;
    away_win_prob: number;
    tie_prob: number;
    away_score: number | null;
    home_score: number | null;
    result: number | null;
    spread_line: number | null;
    location: string | null;
    game_model_code: string | null;
}

export interface TeamInfoRow {
    team_abbr: string;
    team_name: string;
    team_logo_squared: string | null;
}

export interface SimResultGame {
    game_id: string;
    nflverse_game_id: string | null;
    season: number;
    week: number;
    game_type: string | null;
    gameday: string | null;
    weekday: string | null;
    gametime: string | null;
    away_team: string;
    home_team: string;
    away_team_name: string | null;
    home_team_name: string | null;
    away_team_logo: string | null;
    home_team_logo: string | null;
    expected_spread: number;
    predicted_winner: string | null;
    predicted_margin: number;
    home_win_prob: number;
    away_win_prob: number;
    tie_prob: number;
    away_score: number | null;
    home_score: number | null;
    spread_line: number | null;
    location: string | null;
    pick_correct: boolean | null;
}
