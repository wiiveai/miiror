BEGIN TRANSACTION;
CREATE TABLE categories(
    id INTEGER PRIMARY KEY,
    name TEXT UNIQUE
);
INSERT INTO "categories" VALUES(4,'advertising');
INSERT INTO "categories" VALUES(6,'site_analytics');
INSERT INTO "categories" VALUES(7,'social_media');
INSERT INTO "categories" VALUES(9,'cdn');
INSERT INTO "categories" VALUES(11,'unknown');
CREATE TABLE companies (id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT, privacy_url TEXT, website_url TEXT, ghostery_id TEXT, country VARCHAR (2), privacy_contact TEXT, notes TEXT);
INSERT INTO "companies" VALUES('adco','AdCo','It''s an ad company; with a semicolon,
a line break and INSERT INTO "companies" VALUES(''fake'',''Fake'');','http://adco.example/privacy','http://adco.example/','1',NULL,NULL,NULL);
INSERT INTO "companies" VALUES('pxlexample','Pxl Example Ltd.',NULL,NULL,NULL,NULL,'US',NULL,NULL);
INSERT INTO "companies" VALUES('chatterbox','Chatterbox',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "companies" VALUES('fastcdn','FastCDN',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "companies" VALUES('silentco','Silent Co',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE tracker_domains (tracker TEXT NOT NULL, domain TEXT UNIQUE NOT NULL, notes TEXT, FOREIGN KEY (tracker) REFERENCES trackers (id));
INSERT INTO "tracker_domains" VALUES('adco_ads','adco-ads.example',NULL);
INSERT INTO "tracker_domains" VALUES('adco_ads','adco-serve.example',NULL);
INSERT INTO "tracker_domains" VALUES('adco_stats','adco-stats.example',NULL);
INSERT INTO "tracker_domains" VALUES('pxlexample','pxl.example',NULL);
INSERT INTO "tracker_domains" VALUES('chatterbox','chatterbox.example',NULL);
INSERT INTO "tracker_domains" VALUES('chatterbox','Not A Host/..',NULL);
INSERT INTO "tracker_domains" VALUES('fastcdn','fastcdn.example',NULL);
INSERT INTO "tracker_domains" VALUES('orphan','orphan.example',NULL);
INSERT INTO "tracker_domains" VALUES('mystery','mystery.example',NULL);
INSERT INTO "tracker_domains" VALUES('silent','silent.example',NULL);
CREATE TABLE trackers (id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category_id INTEGER, website_url TEXT, company_id TEXT, ghostery_id TEXT, notes TEXT, alias TEXT REFERENCES trackers (id), FOREIGN KEY (category_id) REFERENCES categories (id), FOREIGN KEY (company_id) REFERENCES companies (id));
INSERT INTO "trackers" VALUES('adco_ads','AdCo Ads',4,NULL,'adco','1',NULL,NULL);
INSERT INTO "trackers" VALUES('adco_stats','AdCo Stats',6,NULL,'adco',NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('pxlexample','Pxl Example',6,NULL,'pxlexample',NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('chatterbox','Chatterbox',7,NULL,'chatterbox',NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('fastcdn','FastCDN',9,NULL,'fastcdn',NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('orphan','Orphan',4,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('mystery','Mystery',11,NULL,'adco',NULL,NULL,NULL);
INSERT INTO "trackers" VALUES('silent','Silent',4,NULL,'silentco',NULL,NULL,NULL);
CREATE UNIQUE INDEX tracker_domain_pair ON tracker_domains (tracker, domain);
COMMIT;
