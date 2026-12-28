export class DatabaseContractError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "DatabaseContractError";
  }
}

export class GameRevisionNotFoundError extends Error {
  public constructor(
    public readonly gameId: string,
    public readonly revision: number | null,
  ) {
    super(
      `경기 revision을 찾을 수 없습니다: ${gameId}${revision === null ? "" : ` revision ${String(revision)}`}`,
    );
    this.name = "GameRevisionNotFoundError";
  }
}
