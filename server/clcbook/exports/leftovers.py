"""Removes what a full download that came to nothing left on the drive.

Each can be as large as all the pictures. Two kinds are left when a worker is killed, or when the
database is lost at the wrong moment: a zip that is not finished, and one that has its name while
no export has it.
"""

from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.exports import files, jobs
from clcbook.models import Export


def clear(db: Session, data_dir: Path) -> bool:
    """Has to be the first that the transaction reads, and is to be ended soon after. Whether there
    are unfinished ones that had to stay, because their jobs are being done."""
    # First the files and then the rows: whoever is making one has had its job since before.
    unfinished, finished = files.unfinished(data_dir), files.finished_zips(data_dir)
    if not unfinished and not finished:
        return False
    running = jobs.running(db)
    for job_id, path in unfinished:
        if job_id not in running:
            files.unlink(path)
    if finished.keys() - set(db.scalars(select(Export.sha256))):
        # All rows are held, as when an export is deleted. A worker that is just giving one its
        # name holds its own row until that is stored, and so this waits for it, and then sees it.
        listed = set(db.scalars(select(Export.sha256).with_for_update()))
        for sha256, path in finished.items():
            if sha256 not in listed:
                files.unlink(path)
    return any(job_id in running for job_id, _ in unfinished)
