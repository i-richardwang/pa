ALTER TABLE kernel_board ADD COLUMN chart_style TEXT CHECK (chart_style IS NULL OR json_valid(chart_style));
