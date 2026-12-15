-- Apply locally first, then coordinate shared deployment.

CREATE TABLE checkout_requests (
    customer_id BIGINT UNSIGNED NOT NULL,

    idempotency_key VARCHAR(128)
        CHARACTER SET ascii COLLATE ascii_bin NOT NULL,

    request_hash CHAR(64)
        CHARACTER SET ascii COLLATE ascii_bin NOT NULL,

    response_json JSON NOT NULL,

    created_at DATETIME(3)
        NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (customer_id, idempotency_key),

    CONSTRAINT fk_checkout_requests_customer
        FOREIGN KEY (customer_id)
        REFERENCES customers(id)
        ON DELETE RESTRICT

) ENGINE=InnoDB;