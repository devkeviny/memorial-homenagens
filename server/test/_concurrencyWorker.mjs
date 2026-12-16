// Worker de concorrência real para CT-06: cada thread abre o mesmo arquivo
// SQLite e tenta consumir a MESMA confirmação. O resultado é reportado via
// parentPort; o worker nunca compartilha o FakeJobPort com as outras threads.
import { workerData, parentPort } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

const url = (rel) => pathToFileURL(`${workerData.distRoot}/${rel}`).href;

try {
  const { SqliteSessionStore } = await import(url('server/src/store/sqliteStore.js'));
  const { VinhetaService } = await import(url('server/src/services/vinhetaService.js'));
  const { FakeJobPort } = await import(url('server/src/jobs/jobPort.js'));

  const store = new SqliteSessionStore(workerData.dbPath);
  const fake = new FakeJobPort({ delayMs: 25 });
  const service = new VinhetaService(store, fake);
  try {
    const result = await service.generate({
      sessionId: workerData.sessionId,
      sessionToken: workerData.sessionToken,
      dataVersion: workerData.dataVersion,
      confirmationToken: workerData.confirmationToken,
      audioEnabled: true,
    });
    parentPort.postMessage({
      ok: true,
      replayed: result.replayed,
      status: result.httpStatus,
      jobId: result.job_id,
      providerCalls: fake.calls,
    });
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      code: error && error.code,
      httpStatus: error && error.httpStatus,
      message: String((error && error.message) || error),
    });
  }
} catch (error) {
  parentPort.postMessage({ ok: false, code: 'worker_setup_error', message: String(error) });
}
