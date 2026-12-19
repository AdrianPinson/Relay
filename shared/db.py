import os
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL"], pool_size=12, max_overflow=20)


def query(c, sql, **params):
    return c.execute(text(sql), params)
