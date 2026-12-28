export class WorkspacePersistenceBlockedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "WorkspacePersistenceBlockedError";
  }
}
